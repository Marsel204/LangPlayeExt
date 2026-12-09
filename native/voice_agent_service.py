#!/usr/bin/env python3
"""Lean local live voice agent service for LinguaPlay.

Designed for 8 GB no-GPU laptops as well as GPU workstations:
  - Pure Python stdlib asyncio HTTP (/health) + RFC 6455 WebSocket (/ws) server
    (no FastAPI, Gradio, FastRTC, or OpenAI SDK import overhead).
  - Pluggable OpenAI-compatible SSE streaming LLM client (local CPU/GPU
    llama-server or 9Router).
  - Optional lazy-loaded PipeWire WebRTC AEC3 + direct Silero VAD ONNX +
    faster-whisper (tiny.en default) + Piper CPU ONNX TTS (~240 MB RSS total).
  - Grounded Japanese subtitle/JMdict/JLPT context injection + 0 ms playback
    fast-path + extension-scoped tool calling.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import collections
import ctypes
import hashlib
import http.client
import json
import os
import platform
import queue
import re
import secrets
import shutil
import signal
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.parse
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterator

WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
LOCAL_MODEL_ALIAS = "linguaplay-voice-q4-k-m"
LOCAL_MODEL_STARTUP_TIMEOUT = 90
INFERENCE_PROFILES = ("auto", "cpu-fast", "low-ram", "balanced", "gpu")

SYSTEM_PROMPT = (
    "You are LinguaPlay Sensei, a fast real-time Japanese voice tutor inside a video player. "
    "Speak in short English sentences with no markdown, bullet points, asterisks, or emojis. "
    "Start with a short first clause under 8 words so speech begins immediately. "
    "Trust the grounded subtitle, kana reading, dictionary gloss, and grammar metadata provided in the context. "
    "For a whole-sentence explanation, translate the Line first, then explain its key words and grammar. "
    "If a Selected phrase is provided, treat it as the subject of brief questions unless the user asks about another part or the whole line. "
    "Your reply is read aloud by separate English and Japanese voices. "
    "Write every Japanese word, particle, verb stem, and grammar form in Japanese script (kanji, hiragana, or katakana), such as 昨日, 食べる, は, に, しまう. "
    "Never spell Japanese words in Latin letters, and do not add parenthetical readings unless asked. "
    "Never say you cannot read aloud or speak audio; the app reads Japanese aloud for you. "
    "Use Prev and Next only as context unless the user asks about them. "
    "If the user refers to a subtitle you do not have, ask them to select it. "
    "For meaning, grammar, nuance, or reading questions, answer directly without tools."
)

LINGUAPLAY_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "pause_video",
            "description": "Pause the current video.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "play_video",
            "description": "Resume playing the current video.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "replay_current_line",
            "description": "Replay the current subtitle line from its start.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "seek_relative",
            "description": "Jump video backward or forward by a number of seconds (negative = back).",
            "parameters": {
                "type": "object",
                "properties": {"seconds": {"type": "integer"}},
                "required": ["seconds"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_playback_rate",
            "description": "Change video playback speed (0.5 to 2.0, e.g. 0.75, 1.0, 1.25).",
            "parameters": {
                "type": "object",
                "properties": {"rate": {"type": "number"}},
                "required": ["rate"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "save_anki_card",
            "description": "Save a Japanese word from the current subtitle to the user's Anki deck.",
            "parameters": {
                "type": "object",
                "properties": {"word": {"type": "string"}},
                "required": ["word"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "mark_word_status",
            "description": "Mark a Japanese word as learning or known.",
            "parameters": {
                "type": "object",
                "properties": {
                    "word": {"type": "string"},
                    "status": {"type": "string", "enum": ["learning", "known"]},
                },
                "required": ["word", "status"],
            },
        },
    },
]

ALLOWED_TOOL_NAMES = frozenset(t["function"]["name"] for t in LINGUAPLAY_TOOLS)

_MARKDOWN_RE = re.compile(r"[`*_#~\[\]]+")
_THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_TOOL_XML_RE = re.compile(r"</?(?:tool_?call|function|parameter|think)[^>]*>", re.IGNORECASE)
_NOISE_WORDS = frozenset({"oh", "uh", "um", "ah", "hm", "hmm", "mm", "mhm", "eh", "er", "huh"})
_STOP_PHRASES = frozenset({
    "stop", "stop talking", "shut up", "be quiet", "quiet",
    "silence", "cancel", "never mind", "nevermind", "hold on", "wait",
})
_SPOKEN_NUMBERS: dict[str, int] = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "fifteen": 15,
    "twenty": 20, "thirty": 30, "forty": 40, "forty five": 45, "sixty": 60,
}

PIPEWIRE_AEC_CONF = """context.properties = {
  log.level = 1
}
context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.*       = support/libspa-support
}
context.modules = [
  { name = libpipewire-module-rt
    args = { rt.prio = 88 }
    flags = [ ifexists nofail ]
  }
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-adapter }
  { name = libpipewire-module-echo-cancel
    args = {
      library.name   = aec/libspa-aec-webrtc
      node.latency   = 512/16000
      audio.rate     = 16000
      audio.channels = 1
      aec.args = {
        webrtc.gain_control       = true
        webrtc.extended_filter    = true
        webrtc.noise_suppression  = true
        webrtc.voice_detection    = false
        webrtc.experimental_agc   = true
        webrtc.high_pass_filter   = true
      }
      source.props = {
        node.name        = "linguaplay_aec_source"
        node.description = "LinguaPlay Live Mic (WebRTC AEC)"
        media.class      = Audio/Source
      }
      sink.props = {
        node.name        = "linguaplay_aec_sink"
        node.description = "LinguaPlay Live Playback (WebRTC AEC Ref)"
        media.class      = Audio/Sink
      }
    }
  }
]
"""


_JAPANESE_CHAR = (
    r"[々〆〇\u3041-\u309f\u30a1-\u30ff\u31f0-\u31ff"
    r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff66-\uff9f\U00020000-\U000323af]"
)
_JAPANESE_WORD = rf"[0-9０-９]*{_JAPANESE_CHAR}+"
_JAPANESE_SPEECH_RE = re.compile(
    rf"({_JAPANESE_WORD}(?:[、。！？…「」『』（）\s]+{_JAPANESE_WORD})*[、。！？…]*)"
)
_READING_AFTER_JAPANESE_RE = re.compile(
    rf"(?P<jp>{_JAPANESE_WORD}(?:[、。！？…「」『』\s]*{_JAPANESE_WORD})*)"
    r"(?P<sep>[、。！？…「」『』\"'”’\s]*)[（(](?P<note>[^()（）]+)[)）]"
)
_ECHO_AFTER_JAPANESE_RE = re.compile(
    rf"(?P<jp>{_JAPANESE_WORD}(?:[、。！？…「」『』\s]*{_JAPANESE_WORD})*)"
    r"(?:\s+(?P<link>is|as|pronounced(?:\s+as)?|read(?:\s+as)?))?\s+"
    r"(?P<romaji>[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+(?:\s+[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+){0,5}?)"
    r"(?=\s+(?:means?|meaning|is|are|marks?|shows?|adds?|indicates?|expresses?|comes?|translates?|refers?|equals?|for|to|in|when|with|or|and)\b|\s*[=,:;.!?]|$)",
    re.IGNORECASE,
)
_ROMAJI_BEFORE_JAPANESE_RE = re.compile(
    r"(?:^|(?<=\s))(?P<romaji>[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+(?:\s+[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+){0,4})"
    rf"\s*,\s*(?P<jp>{_JAPANESE_WORD}(?:[、。！？…「」『』\s]*{_JAPANESE_WORD})*)(?P<trail>\s*,)?",
    re.IGNORECASE,
)
_READING_LINE_RE = re.compile(
    r"^(?:(?:the\s+)?(?:romaji|rōmaji|romanization|reading|kana(?:\s+reading)?)(?:\s+(?:for|of)\s+[^:.!?]+?)?"
    r"(?:\s*[:：]\s*|\s+is\s+)|in\s+(?:romaji|rōmaji|romanization)[,:]\s*|"
    r"(?:it|this|the word|the phrase|that)\s+is\s+pronounced\s+|kana\s+reads\s+)(.+)$",
    re.IGNORECASE,
)
_QUOTED_READING_RE = re.compile(
    r"(?:(?P<read>\b(?:please\s+)?(?:read|say|pronounce))\s+|"
    r"(?P<subject>\b(?:the|this)\s+(?:phrase|word|sentence|line))\s+)?"
    r'(?:"([^"]+)"|“([^”]+)”)',
    re.IGNORECASE,
)
_JAPANESE_REFERENCE_RE = re.compile(r"\b(?:the|this|that)\s+(?:phrase|word|sentence|line|expression)\s*$", re.IGNORECASE)
_READING_GLOSS_RE = re.compile(r"^([\w\s’'-]+?)\s+(means\b.+|translates\s+to\b.+)", re.IGNORECASE)
_INLINE_INITIAL_ROMAJI_RE = re.compile(
    r"^(?P<romaji>[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+(?:\s+[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+){0,5})"
    r"\s+(?P<rest>(?:means?|is|are|marks?|shows?|adds?|indicates?|expresses?|comes?\s+from|translates?\s+to|refers?\s+to|equals?)\b.*|=\s*.+)$",
    re.IGNORECASE,
)
_INLINE_INTRODUCED_ROMAJI_RE = re.compile(
    r"(?P<prefix>\b(?:(?:the|a)\s+)?(?P<kind>word|verb|phrase|suffix|prefix|particle|grammar|expression|form|term|"
    r"auxiliary(?:\s+verb)?|adjective|noun|adverb|ending|stem)|"
    r"\b(?:te-form|ta-form|past\s+tense|present\s+tense|dictionary\s+form|plain\s+form|polite\s+form|casual\s+form|negative\s+form|root|stem)\s+of|"
    r"\bcomes?\s+from(?:\s+the\s+verb)?|\bderived\s+from|\bshort\s+for|"
    r"\b(?:requests?|words?|particles?|expressions?|phrases?)\s+like)\s+"
    r"(?P<romaji>[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+(?:\s+[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’\-]+){0,3})",
    re.IGNORECASE,
)
_REFUSAL_PREFIX_RE = re.compile(
    r"^(?:I\s+(?:can't|cannot)\s+(?:read\s+audio|read\s+it\s+aloud|read\s+aloud|speak)(?:\s+directly)?(?:\s+here)?|"
    r"(?:please\s+)?use\s+the\s+(?:player's\s+)?read[- ]aloud\s+(?:button|feature)|"
    r"(?:please\s+)?select\s+the\s+text\s+in\s+the\s+player\s+to\s+hear\s+it)"
    r"(?:\s*,?\s*but\s+)?",
    re.IGNORECASE,
)
_ROMAJI_WORD_RE = re.compile(r"(?:(?:sh|ch|ts|[kgnhbpmr]y|[bdfghjkmnprstwz])?[aiueo]|n'(?=[aiueoy])|n(?![aiueoy])|m(?=[bp])|([kpst])(?=\1))+")
_ROMAJI_CUE_RE = re.compile(r"(?:sh|ch|ts|[kgnhbpmr]y)[aiueo]|(?:ou|uu|ii|ee|aa|kk|ss|tt|pp)")
_JAPANESE_PARTICLE_ROMAJI = frozenset({"wa", "ga", "wo", "o", "ni", "de", "yo", "ne", "ka", "mo", "no", "to", "e", "he"})
_ENGLISH_WORDS_IN_ROMAJI_SPACE = frozenset({
    "a", "abide", "abode", "abuse", "again", "age", "ago", "amide", "amuse", "an", "and",
    "anime", "anode", "anyone", "ape", "are", "area", "aroma", "aside", "assume", "ate",
    "auto", "babe", "bake", "ban", "banana", "bare", "base", "be", "bee", "before", "behave",
    "beside", "beta", "bin", "bite", "bitten", "bone", "button", "chime", "chosen", "damage",
    "dare", "data", "date", "daze", "debate", "define", "den", "denote", "depose", "derive",
    "desire", "devote", "die", "dime", "dine", "diode", "divide", "do", "dome", "donate",
    "done", "dosage", "dose", "doze", "due", "emoji", "entire", "era", "erode", "evade",
    "eve", "even", "everyone", "fade", "fake", "fan", "fare", "fate", "fee", "figure", "fin",
    "fine", "finite", "fire", "foe", "for", "fume", "fun", "furigana", "fuse", "future",
    "game", "garage", "gate", "gave", "gaze", "gene", "go", "gone", "guide", "gun", "happen",
    "hare", "hate", "have", "haze", "he", "hen", "here", "hero", "hi", "hidden", "hide",
    "hiragana", "hire", "hoe", "home", "hope", "hose", "hue", "huge", "human", "humane", "i",
    "idea", "image", "in", "inn", "insane", "inside", "into", "invade", "invite", "ion",
    "ire", "is", "it", "joke", "kana", "kanji", "karaoke", "katakana", "kin", "kite",
    "kitten", "made", "make", "mama", "man", "manage", "manga", "mare", "mate", "mature",
    "maze", "me", "mean", "mega", "men", "menu", "meta", "mime", "mine", "mini", "minute",
    "mirage", "misuse", "mitten", "mode", "more", "move", "movie", "mute", "name", "native",
    "nature", "negative", "nine", "no", "node", "none", "nose", "note", "noun", "ode", "of",
    "on", "one", "onto", "ooze", "open", "opera", "oppose", "or", "ore", "owe", "page", "pan",
    "papa", "parade", "pea", "pen", "pie", "pin", "poke", "pose", "positive", "potato", "pun",
    "pure", "rage", "rain", "ramen", "ran", "rare", "rate", "raze", "reason", "refuse",
    "regime", "remote", "rename", "reside", "resume", "retire", "revive", "ride", "robe",
    "romaji", "rome", "rope", "rose", "rotate", "rotten", "rude", "run", "rye", "sage",
    "sake", "same", "savage", "save", "sea", "season", "see", "senate", "sensei", "severe",
    "she", "side", "sin", "site", "size", "so", "soda", "sofa", "some", "someone", "son",
    "soon", "sudden", "sue", "sun", "sure", "sushi", "take", "tan", "tea", "ten", "the",
    "tide", "tie", "time", "tin", "tirade", "tire", "to", "toe", "tomato", "tome", "ton",
    "tone", "too", "tuba", "tube", "tuna", "tune", "unite", "us", "usage", "use", "van",
    "via", "vie", "vote", "wade", "wage", "wake", "wan", "ware", "was", "wave", "we", "wee",
    "were", "wide", "win", "wine", "wire", "woe", "woke", "woman", "women", "won", "woo",
    "wooden", "you", "zen", "zero", "zone", "zoo",
})
_MACRON_EXPANSIONS = str.maketrans({
    "ā": "aa", "ī": "ii", "ū": "uu", "ē": "ee", "ō": "ou",
    "â": "aa", "î": "ii", "û": "uu", "ê": "ee", "ô": "ou",
})
_ROMAJI_TO_HIRAGANA: dict[str, str] = {
    "kya": "きゃ", "kyu": "きゅ", "kyo": "きょ",
    "sha": "しゃ", "shu": "しゅ", "sho": "しょ", "sya": "しゃ", "syu": "しゅ", "syo": "しょ",
    "cha": "ちゃ", "chu": "ちゅ", "cho": "ちょ", "tya": "ちゃ", "tyu": "ちゅ", "tyo": "ちょ", "cya": "ちゃ", "cyu": "ちゅ", "cyo": "ちょ",
    "nya": "にゃ", "nyu": "にゅ", "nyo": "にょ",
    "hya": "ひゃ", "hyu": "ひゅ", "hyo": "ひょ",
    "mya": "みゃ", "myu": "みゅ", "myo": "みょ",
    "rya": "りゃ", "ryu": "りゅ", "ryo": "りょ",
    "gya": "ぎゃ", "gyu": "ぎゅ", "gyo": "ぎょ",
    "ja": "じゃ", "ju": "じゅ", "jo": "じょ", "jya": "じゃ", "jyu": "じゅ", "jyo": "じょ", "zya": "じゃ", "zyu": "じゅ", "zyo": "じょ",
    "bya": "びゃ", "byu": "びゅ", "byo": "びょ",
    "pya": "ぴゃ", "pyu": "ぴゅ", "pyo": "ぴょ",
    "shi": "し", "chi": "ち", "tsu": "つ", "dzu": "づ",
    "ka": "か", "ki": "き", "ku": "く", "ke": "け", "ko": "こ",
    "sa": "さ", "si": "し", "su": "す", "se": "せ", "so": "そ",
    "ta": "た", "ti": "ち", "tu": "つ", "te": "て", "to": "と",
    "na": "な", "ni": "に", "nu": "ぬ", "ne": "ね", "no": "の",
    "ha": "は", "hi": "ひ", "fu": "ふ", "hu": "ふ", "he": "へ", "ho": "ほ",
    "ma": "ま", "mi": "み", "mu": "む", "me": "め", "mo": "も",
    "ya": "や", "yu": "ゆ", "yo": "よ",
    "ra": "ら", "ri": "り", "ru": "る", "re": "れ", "ro": "ろ",
    "wa": "わ", "wo": "を",
    "ga": "が", "gi": "ぎ", "gu": "ぐ", "ge": "げ", "go": "ご",
    "za": "ざ", "ji": "じ", "zi": "じ", "zu": "ず", "ze": "ぜ", "zo": "ぞ",
    "da": "だ", "di": "ぢ", "du": "づ", "de": "で", "do": "ど",
    "ba": "ば", "bi": "び", "bu": "ぶ", "be": "べ", "bo": "ぼ",
    "pa": "ぱ", "pi": "ぴ", "pu": "ぷ", "pe": "ぺ", "po": "ぽ",
    "a": "あ", "i": "い", "u": "う", "e": "え", "o": "お",
}


def clean_for_speech(text: str) -> str:
    text = _THINK_RE.sub("", text)
    text = _TOOL_XML_RE.sub("", text)
    text = _MARKDOWN_RE.sub("", text)
    return re.sub(r"\s+", " ", text).strip()


def normalize_romaji_reading(text: str) -> str:
    unaccented = "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.combining(c))
    collapsed = re.sub(r"([bcdfghjklmnpqrstvwxyz])\1{2,}", r"\1\1", unaccented.lower())
    return " ".join(collapsed.strip(" \"'“”‘’.,;:!?。、？！").replace("’", "'").replace("-", " ").split())


def romaji_to_hiragana(text: str) -> str:
    expanded = text.lower().translate(_MACRON_EXPANSIONS).replace("’", "'")
    s = re.sub(r"([bcdfghjklmnpqrstvwxyz])\1{2,}", r"\1\1", expanded)
    out: list[str] = []
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch.isspace() or ch == "-":
            if out and out[-1] != " ":
                out.append(" ")
            i += 1
            continue
        if ch == "'":
            i += 1
            continue
        if s[i:i + 3] == "tch":
            out.append("っ")
            i += 1
            continue
        if i + 1 < n and ch == s[i + 1] and ch in "kstpc":
            out.append("っ")
            i += 1
            continue
        if ch == "n":
            if i + 1 == n:
                out.append("ん")
                i += 1
                continue
            nxt = s[i + 1]
            if nxt == "'":
                out.append("ん")
                i += 2
                continue
            if nxt == "n" or nxt not in "aiueoy":
                out.append("ん")
                i += 1
                continue
        if ch == "m" and i + 1 < n and s[i + 1] in "bp":
            out.append("ん")
            i += 1
            continue
        matched = False
        for length in (3, 2, 1):
            chunk = s[i:i + length]
            kana = _ROMAJI_TO_HIRAGANA.get(chunk)
            if kana is not None:
                out.append(kana)
                i += length
                matched = True
                break
        if not matched:
            return ""
    return "".join(out).strip()


def _normalize_kana_for_match(text: str) -> str:
    chars: list[str] = []
    vowel_map = {
        "あ": "あ", "か": "あ", "さ": "あ", "た": "あ", "な": "あ", "は": "あ", "ま": "あ", "や": "あ", "ら": "あ", "わ": "あ",
        "が": "あ", "ざ": "あ", "だ": "あ", "ば": "あ", "ぱ": "あ", "ゃ": "あ",
        "い": "い", "き": "い", "し": "い", "ち": "い", "に": "い", "ひ": "い", "み": "い", "り": "い", "ぎ": "い", "じ": "い", "ぢ": "い", "び": "い", "ぴ": "い",
        "う": "う", "く": "う", "す": "う", "つ": "う", "ぬ": "う", "ふ": "う", "む": "う", "ゆ": "う", "る": "う", "ぐ": "う", "ず": "う", "づ": "う", "ぶ": "う", "ぷ": "う", "ゅ": "う",
        "え": "え", "け": "え", "せ": "え", "て": "え", "ね": "え", "へ": "え", "め": "え", "れ": "え", "げ": "え", "ぜ": "え", "で": "え", "べ": "え", "ぺ": "え",
        "お": "お", "こ": "お", "そ": "お", "と": "お", "の": "お", "ほ": "お", "も": "お", "よ": "お", "ろ": "お", "を": "お", "ご": "お", "ぞ": "お", "ど": "お", "ぼ": "お", "ぽ": "お", "ょ": "お",
    }
    for ch in text:
        code = ord(ch)
        if 0x30A1 <= code <= 0x30F6:
            ch = chr(code - 0x60)
        if ch == "ー" and chars:
            chars.append(vowel_map.get(chars[-1], ""))
        elif 0x3041 <= ord(ch) <= 0x3096:
            chars.append(ch)
    norm = "".join(chars).replace("を", "お").replace("おう", "おお")
    return norm


def _romaji_matches_kana(note: str, jp_text: str) -> bool:
    if not jp_text or any(not (0x3040 <= ord(c) <= 0x30FF or c in "ー、。！？…「」『』 ") for c in jp_text):
        return False
    jp_norm = _normalize_kana_for_match(jp_text)
    if not jp_norm:
        return False
    romaji_kana = romaji_to_hiragana(note)
    if not romaji_kana:
        return False
    note_norm = _normalize_kana_for_match(romaji_kana)
    if note_norm == jp_norm:
        return True
    # Particle reading equivalences: は↔わ, へ↔え
    return jp_norm.replace("は", "わ").replace("へ", "え") == note_norm.replace("は", "わ").replace("へ", "え")


def spoken_tutor_clause(
    clause: str,
    romaji_hints: tuple[str, ...],
    reading_target: str,
    spoken_japanese: set[str],
    *,
    has_spoken: bool = False,
) -> str:
    hint_tokens = frozenset(
        tok for hint in romaji_hints for tok in hint.split()
        if len(tok) >= 3 and tok not in _ENGLISH_WORDS_IN_ROMAJI_SPACE
    )

    def is_romaji_token(word: str, *, allow_particle: bool = False) -> bool:
        if not word:
            return False
        if allow_particle and word in _JAPANESE_PARTICLE_ROMAJI:
            return True
        if word in _ENGLISH_WORDS_IN_ROMAJI_SPACE:
            return False
        return bool(_ROMAJI_WORD_RE.fullmatch(word))

    def is_reading(note: str, *, labeled: bool = False, bare: bool = False, allow_single: bool = False, allow_particles: bool = False) -> bool:
        reading = normalize_romaji_reading(note)
        if not reading:
            return False
        words = reading.split()
        if (labeled or len(reading) >= 4) and any(f" {reading} " in f" {hint} " for hint in romaji_hints):
            if labeled or not all(w in _ENGLISH_WORDS_IN_ROMAJI_SPACE for w in words):
                return True
        has_romaji_cue = _ROMAJI_CUE_RE.search(reading)
        if bare:
            if len(words) < 2 or (len(words) < 4 and not has_romaji_cue):
                return False
            if all(w in _ENGLISH_WORDS_IN_ROMAJI_SPACE for w in words):
                return False
            return all(is_romaji_token(w, allow_particle=True) for w in words)
        if labeled:
            return all(_ROMAJI_WORD_RE.fullmatch(w) for w in words)
        if allow_single:
            if len(words) == 1:
                return is_romaji_token(words[0], allow_particle=allow_particles)
            if any(w not in _ENGLISH_WORDS_IN_ROMAJI_SPACE and _ROMAJI_WORD_RE.fullmatch(w) for w in words):
                return all(is_romaji_token(w, allow_particle=True) for w in words)
            return False
        if any(w in _ENGLISH_WORDS_IN_ROMAJI_SPACE for w in words) or (len(words) < 2 and not has_romaji_cue):
            return False
        return all(_ROMAJI_WORD_RE.fullmatch(word) for word in words)

    if spoken_japanese:
        if re.fullmatch(
            r"(?:I (?:can't|cannot) (?:read audio|read it aloud|read aloud|speak)(?: directly)?(?: here)?|"
            r"(?:please )?use the (?:player's )?read[- ]aloud (?:button|feature)|"
            r"(?:(?:let us|let's|I will|please) )?read (?:this|the) (?:phrase|sentence|line|part)(?: now)?|"
            r"(?:please )?select the text in the player to hear it)[.!]?", clause, re.IGNORECASE,
        ):
            return ""
        stripped_refusal = _REFUSAL_PREFIX_RE.sub("", clause).strip()
        if stripped_refusal != clause:
            if not stripped_refusal:
                return ""
            clause = stripped_refusal[0].upper() + stripped_refusal[1:]

    labeled_reading = _READING_LINE_RE.fullmatch(clause)
    if labeled_reading:
        payload = labeled_reading[1].strip()
        if _JAPANESE_SPEECH_RE.search(payload):
            clause = payload
        else:
            if spoken_japanese or has_spoken or not reading_target:
                return ""
            clause = reading_target
    elif is_reading(clause, bare=True):
        if spoken_japanese or has_spoken or not reading_target:
            return ""
        clause = reading_target

    if spoken_japanese:
        gloss = _READING_GLOSS_RE.fullmatch(clause)
        if gloss and len(gloss[1].split()) >= 3 and is_reading(gloss[1], labeled=True):
            clause = f"That phrase {gloss[2]}"

    def omit_reading_note(match: re.Match[str]) -> str:
        note = match["note"].strip()
        jp = match["jp"]
        if _JAPANESE_SPEECH_RE.search(note) and not re.search(r"[A-Za-z]", note):
            return f"{jp}{match['sep']}"
        labeled = _READING_LINE_RE.fullmatch(note)
        inner = labeled[1] if labeled else note
        if (
            labeled is not None
            or _romaji_matches_kana(inner, jp)
            or is_reading(inner, allow_single=True, allow_particles=False)
        ):
            return f"{jp}{match['sep']}"
        return match[0]

    clause = _READING_AFTER_JAPANESE_RE.sub(omit_reading_note, clause)

    def omit_echo_after_japanese(match: re.Match[str]) -> str:
        jp = match["jp"]
        romaji = match["romaji"]
        link = (match["link"] or "").lower()
        if _romaji_matches_kana(romaji, jp) or is_reading(romaji, allow_single=True, allow_particles=False):
            return f"{jp}," if link == "is" else jp
        return match[0]

    clause = _ECHO_AFTER_JAPANESE_RE.sub(omit_echo_after_japanese, clause)

    def omit_romaji_before_japanese(match: re.Match[str]) -> str:
        romaji = match["romaji"]
        jp = match["jp"]
        if _romaji_matches_kana(romaji, jp) or is_reading(romaji, allow_single=True, allow_particles=False):
            return jp
        return match[0]

    clause = _ROMAJI_BEFORE_JAPANESE_RE.sub(omit_romaji_before_japanese, clause)

    def omit_quoted_reading(match: re.Match[str]) -> str:
        note = match[3] or match[4]
        if not is_reading(note, labeled=bool(match["read"]), allow_single=bool(match["subject"])):
            return match[0]
        if match["read"]:
            return "" if spoken_japanese else reading_target
        return match["subject"] or "that phrase"

    clause = _QUOTED_READING_RE.sub(omit_quoted_reading, clause)

    # Convert remaining inline romaji inside English prose to hiragana so the Japanese voice reads it natively.
    def romaji_span_to_kana(span: str, *, allow_particles: bool = False) -> str | None:
        norm = normalize_romaji_reading(span)
        words = norm.split()
        if not words:
            return None
        if len(words) == 1:
            if not is_romaji_token(words[0], allow_particle=allow_particles):
                return None
        else:
            if not any(w not in _ENGLISH_WORDS_IN_ROMAJI_SPACE and _ROMAJI_WORD_RE.fullmatch(w) for w in words):
                return None
            if not all(is_romaji_token(w, allow_particle=True) for w in words):
                return None
        kana = romaji_to_hiragana(span)
        return kana or None

    initial_match = _INLINE_INITIAL_ROMAJI_RE.fullmatch(clause)
    if initial_match:
        rest = initial_match["rest"]
        allow_p = bool(re.match(r"^(?:marks?|means?|is\b|=)", rest, re.IGNORECASE))
        kana = romaji_span_to_kana(initial_match["romaji"], allow_particles=allow_p)
        if kana:
            if rest.startswith("="):
                rest = f"means {rest[1:].lstrip()}"
            clause = f"{kana} {rest}"

    pos = 0
    while True:
        match = _INLINE_INTRODUCED_ROMAJI_RE.search(clause, pos)
        if match is None:
            break
        prefix = match["prefix"]
        kind = (match["kind"] or "").lower()
        words = match["romaji"].split()
        consumed: list[str] = []
        allow_p = kind == "particle"
        for idx, raw_w in enumerate(words):
            w = normalize_romaji_reading(raw_w)
            if not w:
                break
            if idx == 0:
                if not is_romaji_token(w, allow_particle=allow_p):
                    break
                consumed.append(raw_w)
            else:
                if is_romaji_token(w, allow_particle=True) and (w not in _ENGLISH_WORDS_IN_ROMAJI_SPACE or w in _JAPANESE_PARTICLE_ROMAJI):
                    consumed.append(raw_w)
                else:
                    break
        while len(consumed) > 1 and normalize_romaji_reading(consumed[-1]) in _ENGLISH_WORDS_IN_ROMAJI_SPACE:
            consumed.pop()
        kana = romaji_span_to_kana(" ".join(consumed), allow_particles=allow_p) if consumed else None
        if not kana:
            pos = match.start("romaji")
            continue
        # Replace only the consumed words so later patterns (e.g. "te-form of matu") remain visible.
        consumed_re = r"\s+".join(re.escape(w) for w in consumed)
        span_match = re.match(consumed_re, clause[match.start("romaji"):])
        if not span_match:
            pos = match.end("prefix")
            continue
        rep_start = match.start("romaji")
        rep_end = rep_start + span_match.end()
        clause = clause[:rep_start] + kana + clause[rep_end:]
        pos = rep_start + len(kana)

    if hint_tokens:
        def convert_hint_token(match: re.Match[str]) -> str:
            raw = match[0]
            norm = normalize_romaji_reading(raw)
            if norm in hint_tokens:
                kana = romaji_to_hiragana(raw)
                if kana:
                    return kana
            return raw

        clause = re.sub(r"\b[A-Za-zāīūēōâîûêôĀĪŪĒŌ'’]{3,}\b", convert_hint_token, clause)

    english_prose = any(char.isalnum() for char in _JAPANESE_SPEECH_RE.sub("", clause))

    def japanese_key(text: str) -> str:
        return re.sub(r"[^\w]", "", unicodedata.normalize("NFKC", text))

    target_key = japanese_key(reading_target)

    def quote_japanese_once(match: re.Match[str]) -> str:
        key = japanese_key(match[0])
        repeats_target = not english_prose and len(target_key) > 1 and target_key in spoken_japanese and target_key in key
        if key in spoken_japanese or repeats_target:
            preceding = clause[:match.start()].rstrip(" \"'“‘「『")
            if not english_prose or _JAPANESE_REFERENCE_RE.search(preceding):
                return ""
            if len(spoken_japanese) > 1:
                return match[0]
            return "that phrase"
        spoken_japanese.add(key)
        return match[0]

    spoken = _JAPANESE_SPEECH_RE.sub(quote_japanese_once, clause)
    return clean_for_speech(re.sub(r'""|“”|「」|『』', "", spoken))


def is_noise_hallucination(text: str) -> bool:
    cleaned = re.sub(r"[^a-zA-Z0-9\u3040-\u30ff\u4e00-\u9fff\s]", "", text).strip().lower()
    if not cleaned:
        return True
    words = cleaned.split()
    return len(words) == 1 and words[0] in _NOISE_WORDS


def is_stop_command(text: str) -> bool:
    cleaned = re.sub(r"[^a-zA-Z0-9\s]", "", text).strip().lower()
    return cleaned in _STOP_PHRASES


def extract_ready_clauses(buffer: str, min_comma_words: int = 5) -> tuple[list[str], str]:
    ready: list[str] = []
    remaining = buffer
    while remaining:
        match = None
        for m in re.finditer(r'\([^)]*(?:\)|$)|（[^）]*(?:）|$)|"[^"]*(?:"|$)|“[^”]*(?:”|$)|[.?!,;:。？！]', remaining):
            punct = m[0]
            if punct.startswith(("(", "（", '"', "“")):
                continue
            idx = m.end()
            if punct in ".," and idx < len(remaining) and remaining[idx].isdigit():
                continue
            if punct == "." and idx < len(remaining) and remaining[idx] == ".":
                continue
            candidate = remaining[:idx].strip()
            words = candidate.split()
            if punct in ".?!。？！":
                if len(words) >= 1:
                    match = (candidate, remaining[idx:])
                    break
            elif len(words) >= min_comma_words:
                match = (candidate, remaining[idx:])
                break
        if match is None:
            break
        clause, remaining = match
        cleaned = clean_for_speech(clause)
        if cleaned:
            ready.append(cleaned)
        remaining = remaining.lstrip()
    return ready, remaining


def clamp_str(value: Any, max_len: int) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:max_len]


def normalize_context(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    grammar_in = raw.get("grammarMatches")
    grammar: list[dict[str, str]] = []
    if isinstance(grammar_in, list):
        for item in grammar_in[:4]:
            if not isinstance(item, dict):
                continue
            pat = clamp_str(item.get("pattern"), 64)
            if not pat:
                continue
            grammar.append({
                "level": clamp_str(item.get("level"), 12),
                "pattern": pat,
                "meaning": clamp_str(item.get("meaning"), 120),
            })
    rate = raw.get("playbackRate")
    try:
        rate_f = float(rate) if rate is not None else 1.0
    except (TypeError, ValueError):
        rate_f = 1.0
    rate_f = max(0.25, min(4.0, round(rate_f, 2)))
    return {
        "videoTitle": clamp_str(raw.get("videoTitle"), 160),
        "sentence": clamp_str(raw.get("sentence"), 320),
        "sentenceRomaji": clamp_str(raw.get("sentenceRomaji"), 360),
        "sentenceEn": clamp_str(raw.get("sentenceEn"), 240),
        "previousLine": clamp_str(raw.get("previousLine"), 200),
        "nextLine": clamp_str(raw.get("nextLine"), 200),
        "selectedPhrase": clamp_str(raw.get("selectedPhrase"), 320),
        "activeWord": clamp_str(raw.get("activeWord"), 64),
        "furigana": clamp_str(raw.get("furigana"), 64),
        "romaji": clamp_str(raw.get("romaji"), 96),
        "meaning": clamp_str(raw.get("meaning"), 160),
        "grammarMatches": grammar,
        "playbackRate": rate_f,
    }


def build_grounded_context(ctx: dict[str, Any], *, include_romaji: bool = False) -> str:
    parts: list[str] = []
    if ctx.get("sentence"):
        line = f'Line: "{ctx["sentence"]}"'
        if include_romaji and ctx.get("sentenceRomaji"):
            line += f' ({ctx["sentenceRomaji"]})'
        parts.append(line)
    if ctx.get("sentenceEn"):
        parts.append(f'Translation: "{ctx["sentenceEn"]}"')
    if ctx.get("selectedPhrase"):
        parts.append(f'Selected phrase: "{ctx["selectedPhrase"]}"')
    if ctx.get("previousLine"):
        parts.append(f'Prev: "{ctx["previousLine"]}"')
    if ctx.get("nextLine"):
        parts.append(f'Next: "{ctx["nextLine"]}"')
    if ctx.get("activeWord"):
        w = ctx["activeWord"]
        readings = [x for x in (ctx.get("furigana"), ctx.get("romaji") if include_romaji else "") if x]
        if readings:
            w += f" [{' / '.join(readings)}]"
        if ctx.get("meaning"):
            w += f" = {ctx['meaning']}"
        parts.append(f"Word: {w}")
    if ctx.get("grammarMatches"):
        gtxt = "; ".join(
            f"{g['level']} {g['pattern']} ({g['meaning']})" if g.get("meaning") else f"{g['level']} {g['pattern']}"
            for g in ctx["grammarMatches"]
        )
        parts.append(f"Grammar: {gtxt}")
    return "\n".join(parts)


def build_stt_prompt(ctx: dict[str, Any]) -> str:
    hints: list[str] = ["LinguaPlay", "Sensei", "Anki", "furigana", "romaji"]
    for key in ("romaji", "sentenceRomaji"):
        val = ctx.get(key) or ""
        if val:
            hints.append(val)
    return ", ".join(hints)[:220]


def asks_for_japanese_breakdown(text: str) -> bool:
    if re.search(r"\bexplain\s+(?:(?:the|this|that|selected|highlighted|Japanese)\s+)*word\b", text, re.IGNORECASE):
        return False
    if not re.search(
        r"\b(?:explain|explanation|breakdown|break\s+(?:(?:it|this|that)\s+)?down|walk\s+me\s+through|teach\s+me)\b",
        text, re.IGNORECASE,
    ):
        return False
    subject = re.search(
        r"\b(?:Japanese|grammar|sentence|line|subtitle|phrase|particle|ending|conjugation|construction)\b|\bword\s+by\s+word\b",
        text, re.IGNORECASE,
    )
    shorthand = re.search(
        r"\b(?:explain(?:\s+(?:it|this|that))?|break\s+(?:(?:it|this|that)\s+)?down)"
        r"(?:\s+(?:to|for)\s+me)?\s*[.!?]*$", text, re.IGNORECASE,
    )
    return bool(subject or shorthand)


def _parse_seconds(token: str) -> int | None:
    token = token.strip().lower()
    if token.isdigit():
        return max(1, min(60, int(token)))
    if token in _SPOKEN_NUMBERS:
        return _SPOKEN_NUMBERS[token]
    return None


def normalize_voice_command(user_text: str) -> str:
    norm = re.sub(r"[?!.,。？！]+$", "", user_text.strip()).lower()
    norm = re.sub(r"^(?:(?:please|hey sensei|sensei|okay|ok|can you|could you|would you|will you)[,\s]+)+", "", norm)
    return re.sub(r"[,\s]+(?:please|for me)$", "", norm).strip()


def match_fast_command(user_text: str, ctx: dict[str, Any]) -> dict[str, Any] | None:
    """0 ms deterministic fast-path for unambiguous playback and active-word commands."""
    norm = normalize_voice_command(user_text)
    if not norm:
        return None

    if norm in {"pause", "pause video", "pause the video", "pause it"}:
        return {"name": "pause_video", "arguments": {}, "spoken": "Paused."}

    if norm in {"play", "resume", "continue", "unpause", "play video", "play the video", "resume video", "resume the video"}:
        return {"name": "play_video", "arguments": {}, "spoken": "Playing."}

    if norm in {
        "replay", "repeat", "replay line", "repeat line", "replay that",
        "repeat that", "replay that line", "repeat that line",
        "replay the line", "repeat the line", "replay current line",
        "replay the subtitle", "repeat the subtitle",
    }:
        return {"name": "replay_current_line", "arguments": {}, "spoken": "Replaying."}

    m_seek = re.fullmatch(
        r"(?:(?:jump|go|skip|seek)\s+)?(back|backward|rewind|forward|ahead)"
        r"(?:\s+(?:the\s+)?video)?(?:\s+by)?\s+([a-z0-9]+(?:\s+five)?)(?:\s*(?:s|sec|secs|second|seconds))?",
        norm,
    )
    if m_seek:
        direction = m_seek.group(1)
        secs = _parse_seconds(m_seek.group(2))
        if secs is not None:
            delta = -secs if direction in {"back", "backward", "rewind"} else secs
            label = f"Back {secs} seconds." if delta < 0 else f"Forward {secs} seconds."
            return {"name": "seek_relative", "arguments": {"seconds": delta}, "spoken": label}

    if norm in {"normal speed", "reset speed", "default speed", "speed normal"}:
        return {"name": "set_playback_rate", "arguments": {"rate": 1.0}, "spoken": "Normal speed."}

    if norm in {"slower", "slow down", "play slower"}:
        cur = float(ctx.get("playbackRate") or 1.0)
        nxt = max(0.5, round(cur - 0.15, 2))
        return {"name": "set_playback_rate", "arguments": {"rate": nxt}, "spoken": f"Speed {nxt}."}

    if norm in {"faster", "speed up", "play faster"}:
        cur = float(ctx.get("playbackRate") or 1.0)
        nxt = min(2.0, round(cur + 0.15, 2))
        return {"name": "set_playback_rate", "arguments": {"rate": nxt}, "spoken": f"Speed {nxt}."}

    m_rate = re.fullmatch(
        r"(?:set\s+(?:video\s+)?speed(?:\s+to)?|slow(?:\s+the\s+video)?\s+down\s+to|speed(?:\s+to)?|playback\s+rate)\s+(\d+(?:\.\d+)?)\s*(?:x|%|percent)?",
        norm,
    )
    if m_rate:
        val = float(m_rate.group(1))
        if val > 10:
            val = val / 100.0
        rate = max(0.5, min(2.0, round(val, 2)))
        return {"name": "set_playback_rate", "arguments": {"rate": rate}, "spoken": f"Speed {rate}."}

    if norm in {"save card", "save this word", "add to anki", "save to anki", "add this word to anki", "add card"}:
        word = ctx.get("activeWord") or ""
        if word:
            return {"name": "save_anki_card", "arguments": {"word": word}, "spoken": f"Saved {word}."}

    return None


def vocabulary_request(user_text: str) -> tuple[str | None, str, str | None]:
    """Only vocabulary requests can delegate tool arguments to the model."""
    command = normalize_voice_command(user_text)
    status = re.fullmatch(r"(?:mark|set)(?:\s+(.+?))?\s+as\s+(known|learning)", command)
    if status:
        return "mark_word_status", status[1] or "", status[2]
    save = re.fullmatch(r"(?:save|add)(?:\s+(.+?))?\s+to\s+anki", command)
    if save:
        return "save_anki_card", save[1] or "", None
    return None, "", None


def requested_vocabulary_tool(user_text: str) -> str | None:
    return vocabulary_request(user_text)[0]


def validate_tool_call(name: str, raw_args: str | dict[str, Any]) -> tuple[str, dict[str, Any]] | None:
    if name not in ALLOWED_TOOL_NAMES:
        return None
    if isinstance(raw_args, str):
        try:
            parsed = json.loads(raw_args) if raw_args.strip() else {}
        except json.JSONDecodeError:
            return None
    elif isinstance(raw_args, dict):
        parsed = raw_args
    else:
        return None
    if not isinstance(parsed, dict):
        return None

    if name in {"pause_video", "play_video", "replay_current_line"}:
        return name, {}
    if name == "seek_relative":
        sec = parsed.get("seconds")
        if isinstance(sec, bool) or not isinstance(sec, (int, float)):
            return None
        return name, {"seconds": max(-60, min(60, int(round(sec))))}
    if name == "set_playback_rate":
        rate = parsed.get("rate")
        if isinstance(rate, bool) or not isinstance(rate, (int, float)):
            return None
        val = float(rate)
        if val > 10:
            val = val / 100.0
        return name, {"rate": max(0.5, min(2.0, round(val, 2)))}
    if name == "save_anki_card":
        word = clamp_str(parsed.get("word"), 64)
        if not word:
            return None
        return name, {"word": word}
    if name == "mark_word_status":
        word = clamp_str(parsed.get("word"), 64)
        status = parsed.get("status")
        if not word or status not in {"learning", "known"}:
            return None
        return name, {"word": word, "status": status}
    return None


def default_spoken_for_tool(name: str, args: dict[str, Any]) -> str:
    if name == "pause_video":
        return "Paused."
    if name == "play_video":
        return "Playing."
    if name == "replay_current_line":
        return "Replaying."
    if name == "seek_relative":
        sec = args.get("seconds", 0)
        return f"Back {abs(sec)} seconds." if sec < 0 else f"Forward {sec} seconds."
    if name == "set_playback_rate":
        return f"Speed set to {args.get('rate', 1.0)}."
    if name == "save_anki_card":
        return f"Saved {args.get('word', 'that word')}."
    if name == "mark_word_status":
        return f"Marked {args.get('word', 'that word')} as {args.get('status', 'learning')}."
    return "Done."


def is_allowed_origin(origin: str | None, extra_allowed: set[str] | None = None) -> bool:
    if not origin:
        return True
    if extra_allowed and origin in extra_allowed:
        return True
    if origin.startswith("chrome-extension://") and re.fullmatch(r"chrome-extension://[a-p]{32}/?", origin):
        return True
    try:
        parsed = urllib.parse.urlparse(origin)
        return parsed.scheme in {"http", "https"} and parsed.hostname in {"127.0.0.1", "localhost"}
    except ValueError:
        return False


class OpenAICompatClient:
    """Zero-dependency stdlib OpenAI-compatible SSE streaming client."""

    def __init__(self, base_url: str, model: str, api_key: str = "", timeout: float = 25.0):
        parsed = urllib.parse.urlparse(base_url.rstrip("/"))
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise ValueError(f"Invalid LLM base URL: {base_url}")
        self.base_url = base_url.rstrip("/")
        self.scheme = parsed.scheme
        self.host = parsed.hostname
        self.port = parsed.port or (443 if parsed.scheme == "https" else 80)
        base_path = parsed.path.rstrip("/")
        if not base_path.endswith("/chat/completions"):
            base_path = (base_path or "/v1") + "/chat/completions"
        self.path = base_path
        self.model = model
        self.api_key = api_key
        self.timeout = timeout
        self.is_loopback = self.host in {"127.0.0.1", "localhost"}

    def stream_chat(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
        max_tokens: int = 120,
        temperature: float = 0.3,
        cancel_event: threading.Event | None = None,
    ) -> Iterator[dict[str, Any]]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": True,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if tools:
            payload["tools"] = tools
        if self.is_loopback:
            payload["cache_prompt"] = True

        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "Connection": "close",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        if self.scheme == "https":
            conn: http.client.HTTPConnection = http.client.HTTPSConnection(
                self.host, self.port, timeout=self.timeout, context=ssl.create_default_context()
            )
        else:
            conn = http.client.HTTPConnection(self.host, self.port, timeout=self.timeout)

        try:
            conn.request("POST", self.path, body=body, headers=headers)
            resp = conn.getresponse()
            if resp.status >= 400:
                err_body = resp.read(2048).decode("utf-8", errors="replace")
                raise RuntimeError(f"LLM HTTP {resp.status}: {err_body[:240]}")

            while True:
                if cancel_event is not None and cancel_event.is_set():
                    break
                raw_line = resp.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line or line.startswith(":"):
                    continue
                if not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                except json.JSONDecodeError:
                    continue
                yield chunk
        finally:
            try:
                conn.close()
            except Exception:
                pass

    def complete_chat(
        self,
        messages: list[dict[str, Any]],
        *,
        response_format: dict[str, Any] | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        timeout: float | None = None,
    ) -> tuple[int, bytes]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": False,
        }
        if isinstance(response_format, dict):
            payload["response_format"] = response_format
        if isinstance(temperature, (int, float)) and 0.0 <= float(temperature) <= 2.0:
            payload["temperature"] = float(temperature)
        if isinstance(max_tokens, int) and 1 <= max_tokens <= 4096:
            payload["max_tokens"] = max_tokens
        if self.is_loopback:
            payload["cache_prompt"] = True

        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Connection": "close",
        }
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"

        req_timeout = max(self.timeout, float(timeout)) if timeout else max(self.timeout, 120.0)
        if self.scheme == "https":
            conn: http.client.HTTPConnection = http.client.HTTPSConnection(
                self.host, self.port, timeout=req_timeout, context=ssl.create_default_context()
            )
        else:
            conn = http.client.HTTPConnection(self.host, self.port, timeout=req_timeout)

        try:
            conn.request("POST", self.path, body=body, headers=headers)
            resp = conn.getresponse()
            raw = resp.read(2 * 1024 * 1024)
            return resp.status, raw
        finally:
            try:
                conn.close()
            except Exception:
                pass


@dataclass
class TurnOutcome:
    user: str
    assistant: str
    tool_calls: list[dict[str, Any]]
    ttfa_ms: float


class TutorSession:
    """Manages conversation history, grounded context, fast-path, and streaming turns."""

    def __init__(
        self,
        llm: OpenAICompatClient,
        max_turns: int = 4,
    ):
        self.llm = llm
        self.max_turns = max_turns
        self.context: dict[str, Any] = {}
        self.history: list[dict[str, Any]] = []
        self._history_gen = 0
        self._lock = threading.Lock()

    def update_context(self, raw: dict[str, Any]) -> dict[str, Any]:
        norm = normalize_context(raw)
        with self._lock:
            self.context = norm
        return norm

    def reset_history(self) -> None:
        with self._lock:
            self.history = []
            self._history_gen += 1

    def _snapshot(self) -> tuple[dict[str, Any], list[dict[str, Any]], int]:
        with self._lock:
            return dict(self.context), list(self.history), self._history_gen

    def _append_turn(self, user_text: str, assistant_text: str, expected_gen: int) -> None:
        with self._lock:
            if expected_gen != self._history_gen:
                return
            self.history.append({"role": "user", "content": user_text})
            self.history.append({"role": "assistant", "content": assistant_text})
            max_msgs = self.max_turns * 2
            if len(self.history) > max_msgs:
                self.history = self.history[-max_msgs:]

    def run_turn(
        self,
        user_text: str,
        on_clause: Callable[[str], None] | None = None,
        on_tool_call: Callable[[str, dict[str, Any]], dict[str, Any] | None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> TurnOutcome:
        t0 = time.perf_counter()
        first_clause_ts: float | None = None
        ctx, history, hist_gen = self._snapshot()
        if cancel_event and cancel_event.is_set():
            return TurnOutcome(user=user_text, assistant="", tool_calls=[], ttfa_ms=0.0)

        fast = match_fast_command(user_text, ctx)
        if fast is not None:
            tool_res = on_tool_call(fast["name"], fast["arguments"]) if on_tool_call else {"ok": True}
            if not isinstance(tool_res, dict) or not tool_res.get("ok"):
                spoken = (
                    clean_for_speech(str(tool_res.get("spoken")))
                    if isinstance(tool_res, dict) and tool_res.get("spoken")
                    else "Sorry, the video player did not respond."
                )
            else:
                spoken = clean_for_speech(str(tool_res.get("spoken"))) if tool_res.get("spoken") else fast["spoken"]
            if on_clause and spoken and not (cancel_event and cancel_event.is_set()):
                first_clause_ts = time.perf_counter()
                on_clause(spoken)
            return TurnOutcome(
                user=user_text,
                assistant=spoken,
                tool_calls=[{"name": fast["name"], "arguments": fast["arguments"]}],
                ttfa_ms=round(((first_clause_ts or time.perf_counter()) - t0) * 1000.0, 1),
            )

        asks_about_subtitle = re.search(
            r"\b(?:the|this|that|current|whole|entire|last|previous)\s+"
            r"(?:(?:whole|entire|current|last|previous)\s+)?(?:sentence|line|subtitle)\b",
            user_text, flags=re.IGNORECASE,
        )
        if asks_about_subtitle and not ctx.get("sentence") and not _JAPANESE_SPEECH_RE.search(user_text):
            reply = "I don't have a subtitle to explain yet. Select a line and ask again."
            if on_clause:
                on_clause(reply)
            return TurnOutcome(user=user_text, assistant=reply, tool_calls=[], ttfa_ms=0.0)

        requested_tool, target, status = vocabulary_request(user_text)
        required_word = ""
        if requested_tool:
            generic_target = not target or re.fullmatch(
                r"it|(?:(?:this|that|the)(?:\s+(?:selected|highlighted))?(?:\s+(?:one|word|phrase))?)"
                r"|(?:selected|highlighted) (?:word|phrase)", target,
            )
            if generic_target:
                required_word = ctx.get("activeWord", "") if not target.endswith("phrase") else ""
                if not required_word:
                    reply = "Which word should I save?" if status is None else "Which word should I mark?"
                    if on_clause:
                        on_clause(reply)
                    return TurnOutcome(user=user_text, assistant=reply, tool_calls=[], ttfa_ms=0.0)
            elif _JAPANESE_SPEECH_RE.fullmatch(target):
                required_word = target
        tools = [tool for tool in LINGUAPLAY_TOOLS if tool["function"]["name"] == requested_tool]
        wants_romaji = bool(re.search(r"\b(?:romaji|rōmaji|romaniz\w*)\b", user_text, re.IGNORECASE))
        grounded = build_grounded_context(ctx, include_romaji=wants_romaji)
        user_content = f"[{grounded}]\n{user_text}" if grounded else user_text
        explain_japanese = not requested_tool and asks_for_japanese_breakdown(user_text)
        if explain_japanese:
            # Make general explanation requests explicit for the local tutor.
            user_content += (
                "\nBreak down the Japanese words and grammar requested above. "
                "Quote each relevant Japanese part and explain how it contributes to the meaning."
            )
        system_prompt = SYSTEM_PROMPT
        if wants_romaji:
            system_prompt += (
                " The user asked for romanization: explain using Japanese script first, "
                "then put the romanization only in a final separate sentence starting with 'Romaji:'."
            )
        messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
        messages.extend(history)
        messages.append({"role": "user", "content": user_content})

        romaji_hints = tuple(normalize_romaji_reading(ctx.get(key, "")) for key in ("romaji", "sentenceRomaji"))
        reading_target = ctx.get("selectedPhrase") or ctx.get("activeWord") or ctx.get("sentence") or ""
        explicit_japanese = _JAPANESE_SPEECH_RE.search(user_text)
        if explicit_japanese:
            reading_target = explicit_japanese[0]
        elif re.search(r"\b(?:whole|entire)\s+(?:sentence|line|subtitle)\b", user_text, re.IGNORECASE):
            reading_target = ctx.get("sentence") or reading_target
        spoken_japanese: set[str] = set()

        def speak_model_clause(clause: str) -> None:
            nonlocal first_clause_ts
            spoken = spoken_tutor_clause(
                clause,
                romaji_hints,
                reading_target,
                spoken_japanese,
                has_spoken=first_clause_ts is not None,
            )
            if spoken:
                if first_clause_ts is None:
                    first_clause_ts = time.perf_counter()
                if on_clause:
                    on_clause(spoken)

        if reading_target and re.search(r"\b(?:read|reading|pronounce|pronunciation|romaji)\b", user_text, re.IGNORECASE):
            speak_model_clause(reading_target)

        buf = ""
        parts: list[str] = []
        tc_acc: dict[int, dict[str, str]] = {}

        for chunk in self.llm.stream_chat(
            messages, tools=tools, max_tokens=220, temperature=0.0 if explain_japanese else 0.3,
            cancel_event=cancel_event,
        ):
            if cancel_event and cancel_event.is_set():
                break
            choices = chunk.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            tcs = delta.get("tool_calls")
            if tcs and requested_tool:
                for tc in tcs:
                    idx = tc.get("index", 0)
                    entry = tc_acc.setdefault(idx, {"name": "", "arguments": ""})
                    fn = tc.get("function") or {}
                    if fn.get("name"):
                        entry["name"] += str(fn["name"])
                    if fn.get("arguments"):
                        entry["arguments"] += str(fn["arguments"])

            token = delta.get("content")
            if not token:
                continue
            parts.append(token)
            buf += token
            ready, buf = extract_ready_clauses(buf, min_comma_words=5)
            for clause in ready:
                speak_model_clause(clause)

        if cancel_event and cancel_event.is_set():
            return TurnOutcome(user=user_text, assistant="", tool_calls=[], ttfa_ms=0.0)

        executed_tools: list[dict[str, Any]] = []
        spoken_parts: list[str] = []
        if tc_acc:
            for k in sorted(tc_acc):
                if cancel_event and cancel_event.is_set():
                    break
                raw_tc = tc_acc[k]
                if raw_tc["name"] != requested_tool:
                    continue
                validated = validate_tool_call(raw_tc["name"], raw_tc["arguments"])
                if not validated:
                    continue
                tname, targs = validated
                if (required_word and targs.get("word") != required_word) or (
                    status and targs.get("status") != status
                ):
                    continue
                executed_tools.append({"name": tname, "arguments": targs})
                tool_res = on_tool_call(tname, targs) if on_tool_call else {"ok": True}
                if cancel_event and cancel_event.is_set():
                    break
                if not isinstance(tool_res, dict) or not tool_res.get("ok"):
                    fail_msg = (
                        clean_for_speech(str(tool_res.get("spoken")))
                        if isinstance(tool_res, dict) and tool_res.get("spoken")
                        else "Sorry, I could not complete that action."
                    )
                    spoken_parts.append(fail_msg)
                elif tool_res.get("spoken"):
                    spoken_parts.append(clean_for_speech(str(tool_res["spoken"])))
                else:
                    spoken_parts.append(default_spoken_for_tool(tname, targs))
            if cancel_event and cancel_event.is_set():
                return TurnOutcome(user=user_text, assistant="", tool_calls=[], ttfa_ms=0.0)

        assistant_text = clean_for_speech(" ".join(spoken_parts) if spoken_parts else "".join(parts))
        tail = assistant_text if spoken_parts else clean_for_speech(buf)
        if not assistant_text:
            assistant_text = tail = "I couldn't get a response. Please try again."
        if tail:
            speak_model_clause(tail)

        if assistant_text and not (cancel_event and cancel_event.is_set()):
            self._append_turn(user_text, assistant_text, hist_gen)

        ttfa = round(((first_clause_ts or time.perf_counter()) - t0) * 1000.0, 1)
        return TurnOutcome(user=user_text, assistant=assistant_text, tool_calls=executed_tools, ttfa_ms=ttfa)


# ---------------------------------------------------------------------------
# Lazy-loaded Lean PipeWire + Direct ONNX Audio Engine (zero Gradio/FastRTC)
# ---------------------------------------------------------------------------

def _find_silero_onnx(models_dir: Path | None) -> Path:
    candidates: list[Path] = []
    if models_dir:
        candidates.extend([
            models_dir / "silero_vad.onnx",
            models_dir / "vad" / "silero_vad.onnx",
        ])
    for p in candidates:
        if p.is_file():
            return p
    for sp in sys.path:
        root = Path(sp)
        if not root.is_dir():
            continue
        for hit in root.glob("**/silero_vad*.onnx"):
            if hit.is_file():
                return hit
    raise FileNotFoundError("silero_vad.onnx not found in models dir or site-packages")


def _piper_model_dirs(models_dir: Path | None) -> Iterator[Path]:
    if models_dir is not None:
        yield models_dir / "piper"
    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA")
        base = Path(local_app_data) if local_app_data else (Path.home() / "AppData" / "Local")
        yield base / "LinguaPlay" / "agent" / "models" / "piper"
    yield Path.home() / "voice-agent-bench/models/piper"
    yield Path.home() / ".local/share/linguaplay/agent/models/piper"


def _find_piper_onnx(explicit: str | None, models_dir: Path | None) -> Path:
    if explicit:
        p = Path(explicit).expanduser()
        if p.is_file():
            return p
        raise FileNotFoundError(f"Piper model not found: {p}")
    for directory in _piper_model_dirs(models_dir):
        candidate = directory / "en_US-lessac-medium.onnx"
        if candidate.is_file():
            return candidate
        for hit in directory.glob("*.onnx"):
            if hit.is_file() and not hit.name.startswith("ja_"):
                return hit
    raise FileNotFoundError("Piper ONNX voice model not found; pass --piper-model or --models-dir")


class SileroVADRunner:
    """Adapter supporting Silero VAD v4 (input/sr/h/c), v5 (input/state/sr), and v6 (576-sample input/h/c)."""

    def __init__(self, session: Any, np_mod: Any):
        self.session = session
        self.np = np_mod
        inputs = {i.name: i.shape for i in session.get_inputs()}
        if "state" in inputs:
            self.schema = "v5"
            self.context_len = 64
        elif "sr" in inputs and "h" in inputs and "c" in inputs:
            self.schema = "v4"
            self.context_len = 0
        elif "input" in inputs and "h" in inputs and "c" in inputs:
            self.schema = "v6"
            in_shape = inputs["input"]
            width = in_shape[-1] if isinstance(in_shape, list) and len(in_shape) >= 2 and isinstance(in_shape[-1], int) else 576
            self.context_len = max(0, width - 512)
            h_shape = inputs["h"]
            self._h_shape = tuple(d if isinstance(d, int) and d > 0 else 1 for d in h_shape)
        else:
            raise ValueError(f"Unsupported Silero VAD ONNX input signature: {sorted(inputs)}")
        self._sr = np_mod.array(16000, dtype=np_mod.int64)
        self.reset()
        # Validate model signature with a real 32 ms dummy frame before reporting ready
        self.step(np_mod.zeros(512, dtype=np_mod.float32))
        self.reset()

    def reset(self) -> None:
        np = self.np
        self._ctx = np.zeros(self.context_len, dtype=np.float32) if self.context_len else None
        if self.schema == "v5":
            self._state = np.zeros((2, 1, 128), dtype=np.float32)
        elif self.schema == "v4":
            self._h = np.zeros((2, 1, 64), dtype=np.float32)
            self._c = np.zeros((2, 1, 64), dtype=np.float32)
        else:
            self._h = np.zeros(self._h_shape, dtype=np.float32)
            self._c = np.zeros(self._h_shape, dtype=np.float32)

    def step(self, frame_f32: Any) -> float:
        np = self.np
        if self.context_len:
            window = np.concatenate((self._ctx, frame_f32)).reshape(1, -1)
            self._ctx = frame_f32[-self.context_len:].copy()
        else:
            window = frame_f32.reshape(1, -1)
        if self.schema == "v5":
            out, self._state = self.session.run(None, {"input": window, "state": self._state, "sr": self._sr})
        elif self.schema == "v4":
            out, self._h, self._c = self.session.run(None, {"input": window, "sr": self._sr, "h": self._h, "c": self._c})
        else:
            out, self._h, self._c = self.session.run(None, {"input": window, "h": self._h, "c": self._c})
        return float(np.asarray(out).reshape(-1)[0])


class LeanAudioEngine:
    """Direct ONNX Silero VAD + Piper TTS + faster-whisper + PipeWire AEC3."""

    def __init__(
        self,
        *,
        models_dir: Path | None,
        piper_model: str | None,
        stt_model: str,
        cpu_threads: int,
        vad_threshold: float,
        noise_gate_db: float,
        end_pause_ms: int,
        barge_in_boost: float,
        allow_barge_in: bool,
        on_event: Callable[..., None],
        on_utterance: Callable[..., None],
        on_barge_in: Callable[[], None],
        get_stt_prompt: Callable[[], str],
        get_epoch: Callable[[], int],
    ):
        self.models_dir = models_dir
        self.piper_model = piper_model
        self.stt_model = stt_model
        self.cpu_threads = cpu_threads
        self.vad_threshold = vad_threshold
        self.noise_gate_db = noise_gate_db
        self.end_pause_ms = float(end_pause_ms)
        self.barge_in_boost = barge_in_boost
        self.allow_barge_in = allow_barge_in
        self.on_event = on_event
        self.on_utterance = on_utterance
        self.on_barge_in = on_barge_in
        self.get_stt_prompt = get_stt_prompt
        self.get_epoch = get_epoch

        self.running = threading.Event()
        self.paused = threading.Event()
        self.paused.set()  # Stay paused until an extension client activates listening
        self._commit_lock = threading.Lock()
        self._commit_requested = threading.Event()
        self._commit_seq = 0
        self._active_commit = 0
        self._speak_lock = threading.Lock()
        self._audio_backend: str = "pipewire" if sys.platform.startswith("linux") else "sounddevice"
        self._sd: Any = None
        self._in_stream: Any = None
        self._out_stream: Any = None
        self._play_proc: subprocess.Popen[bytes] | None = None
        self._speaking = threading.Event()
        self._last_stop_ts = 0.0

        self._aec_proc: subprocess.Popen[Any] | None = None
        self._aec_conf_path: Path | None = None
        self._aec_ready = False
        self._rec_proc: subprocess.Popen[bytes] | None = None
        self._utterance_q: queue.Queue[Any] = queue.Queue(maxsize=4)

        self._tts: Any = None
        self._tts_ja: Any = None
        self._tts_sr: int = 22050
        self._stt: Any = None
        self._vad: SileroVADRunner | None = None
        self._np: Any = None
        self._capture_t: threading.Thread | None = None
        self._stt_t: threading.Thread | None = None
        self._capture_ready = threading.Event()
        self._capture_failed = threading.Event()
        self._capture_error: str | None = None

    @property
    def is_audio_available(self) -> bool:
        return self.running.is_set() and self._capture_ready.is_set() and not self._capture_failed.is_set()

    def start(self) -> None:
        os.environ.setdefault("ONNX_PROVIDER", "CPUExecutionProvider")
        import numpy as np
        import onnxruntime as ort
        from faster_whisper import WhisperModel
        from piper import PiperConfig, PiperVoice

        self._np = np
        if self._audio_backend == "sounddevice":
            import sounddevice as sd
            self._sd = sd
            self.on_event({"type": "state", "state": "starting", "detail": "Loading audio device & models..."})
        else:
            self.on_event({"type": "state", "state": "starting", "detail": "Starting PipeWire AEC & models..."})
            self._start_aec()

        silero_path = _find_silero_onnx(self.models_dir)
        vad_opts = ort.SessionOptions()
        vad_opts.intra_op_num_threads = max(1, min(2, self.cpu_threads))
        vad_opts.inter_op_num_threads = 1
        vad_opts.enable_cpu_mem_arena = False
        vad_sess = ort.InferenceSession(str(silero_path), sess_options=vad_opts, providers=["CPUExecutionProvider"])
        self._vad = SileroVADRunner(vad_sess, np)

        tts_opts = ort.SessionOptions()
        tts_opts.intra_op_num_threads = self.cpu_threads
        tts_opts.inter_op_num_threads = 1
        tts_opts.enable_cpu_mem_arena = False

        def load_voice(path: Path) -> PiperVoice:
            config = PiperConfig.from_dict(json.loads(Path(f"{path}.json").read_text(encoding="utf-8")))
            session = ort.InferenceSession(str(path), sess_options=tts_opts, providers=["CPUExecutionProvider"])
            return PiperVoice(config=config, session=session)

        self._tts = load_voice(_find_piper_onnx(self.piper_model, self.models_dir))
        self._tts_sr = self._tts.config.sample_rate
        for _ in self._tts.synthesize("Ready."):
            pass

        for directory in _piper_model_dirs(self.models_dir):
            piper_ja_path = next(iter(sorted(directory.glob("ja_*.onnx"))), None)
            if piper_ja_path is None:
                continue
            try:
                japanese_voice = load_voice(piper_ja_path)
                for _ in japanese_voice.synthesize("準備できました。"):
                    pass
                self._tts_ja = japanese_voice
                print(f"[LinguaPlay Voice Agent] Japanese voice: {piper_ja_path.stem}", flush=True)
                break
            except Exception as exc:
                print(f"[LinguaPlay Voice Agent] Could not load Japanese voice {piper_ja_path}: {exc}", file=sys.stderr)

        self._stt = WhisperModel(
            self.stt_model,
            device="cpu",
            compute_type="int8",
            cpu_threads=self.cpu_threads,
            num_workers=1,
        )
        lang = "en" if self.stt_model.endswith(".en") else None
        list(self._stt.transcribe(np.zeros(8000, dtype=np.float32), language=lang or "en", beam_size=1)[0])

        self.running.set()
        self._capture_ready.clear()
        self._capture_failed.clear()
        self._capture_error = None
        self._stt_t = threading.Thread(target=self._stt_loop, daemon=True)
        self._capture_t = threading.Thread(target=self._capture_loop, daemon=True)
        self._stt_t.start()
        self._capture_t.start()
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            if self._capture_ready.is_set():
                return
            if self._capture_failed.is_set():
                break
            time.sleep(0.05)
        backend_label = "sounddevice" if self._audio_backend == "sounddevice" else "pw-record"
        err = self._capture_error or f"Audio capture ({backend_label}) did not produce PCM frames"
        self.shutdown()
        raise RuntimeError(err)

    def _start_aec(self) -> None:
        try:
            fd, path_str = tempfile.mkstemp(prefix="linguaplay-aec-", suffix=".conf")
            os.close(fd)
            conf = Path(path_str)
            conf.write_text(PIPEWIRE_AEC_CONF, encoding="utf-8")
            self._aec_conf_path = conf
            self._aec_proc = subprocess.Popen(
                ["pipewire", "-c", str(conf)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            for _ in range(25):
                if self._aec_proc.poll() is not None:
                    break
                out = subprocess.run(["wpctl", "status"], capture_output=True, text=True, timeout=2.0, check=False).stdout
                if "linguaplay_aec_source" in out and "linguaplay_aec_sink" in out:
                    self._aec_ready = True
                    return
                time.sleep(0.1)
        except Exception:
            pass
        self._stop_aec()

    def _stop_aec(self) -> None:
        self._aec_ready = False
        if self._aec_proc is not None:
            try:
                self._aec_proc.terminate()
                self._aec_proc.wait(timeout=1.0)
            except Exception:
                try:
                    self._aec_proc.kill()
                except Exception:
                    pass
            self._aec_proc = None
        if self._aec_conf_path is not None:
            try:
                self._aec_conf_path.unlink(missing_ok=True)
            except OSError:
                pass
            self._aec_conf_path = None

    def drain_queued_utterances(self) -> None:
        while not self._utterance_q.empty():
            try:
                self._utterance_q.get_nowait()
            except queue.Empty:
                break

    def set_listening(self, enabled: bool, *, detail: str = "Mic muted") -> None:
        with self._commit_lock:
            self._commit_requested.clear()
            self._active_commit = 0
        if enabled:
            if not self.is_audio_available:
                self.paused.set()
                self.on_event({"type": "state", "state": "error", "detail": self._capture_error or "Audio capture unavailable"})
                return
            self.paused.clear()
            self.on_event({"type": "state", "state": "listening", "detail": "Listening..."})
        else:
            self.paused.set()
            self.drain_queued_utterances()
            self.stop_speaking()
            self.on_event({"type": "state", "state": "paused", "detail": detail})

    def is_commit_active(self, commit_id: int) -> bool:
        with self._commit_lock:
            return commit_id > 0 and self._active_commit == commit_id

    def can_process_utterance(self, commit_id: int) -> bool:
        if commit_id > 0:
            return self.is_commit_active(commit_id)
        return not self.paused.is_set()

    def finish_commit(self, commit_id: int) -> None:
        with self._commit_lock:
            if commit_id > 0 and self._active_commit == commit_id:
                self._active_commit = 0

    def commit_and_pause(self) -> None:
        if not self.is_audio_available:
            with self._commit_lock:
                self._commit_requested.clear()
                self._active_commit = 0
            self.paused.set()
            self.on_event({"type": "state", "state": "paused", "detail": "Standby"})
            return
        with self._commit_lock:
            self._commit_seq += 1
            self._active_commit = self._commit_seq
            self._commit_requested.set()
        self.paused.set()

    def begin_speaking(self) -> None:
        if self._audio_backend == "sounddevice":
            if self._sd is None:
                import sounddevice as sd
                self._sd = sd
            with self._speak_lock:
                self._kill_play_locked()
                stream = self._sd.RawOutputStream(samplerate=self._tts_sr, channels=1, dtype="int16")
                stream.start()
                self._out_stream = stream
                self._speaking.set()
            return
        cmd = [
            "pw-play", "--raw", "--rate", str(self._tts_sr),
            "--channels", "1", "--format", "s16", "--latency", "20ms",
        ]
        if self._aec_ready:
            cmd += ["--target", "linguaplay_aec_sink"]
        cmd.append("-")
        with self._speak_lock:
            self._kill_play_locked()
            self._play_proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self._speaking.set()

    def speak_clause(self, text: str, cancel_event: threading.Event | None = None) -> None:
        if (cancel_event is not None and cancel_event.is_set()) or self._tts is None:
            return
        for index, segment in enumerate(_JAPANESE_SPEECH_RE.split(clean_for_speech(text))):
            if cancel_event is not None and cancel_event.is_set():
                return
            voice = self._tts_ja if index % 2 else self._tts
            if voice is None or not any(char.isalnum() for char in segment):
                continue
            for chunk in voice.synthesize(segment.strip()):
                if cancel_event is not None and cancel_event.is_set():
                    return
                samples = chunk.audio_int16_array
                if len(samples) == 0:
                    continue
                if chunk.sample_rate != self._tts_sr:
                    rate_ratio = chunk.sample_rate / self._tts_sr
                    positions = self._np.arange(round(len(samples) / rate_ratio)) * rate_ratio
                    samples = self._np.interp(positions, self._np.arange(len(samples)), samples)
                if not self._speaking.is_set():
                    self.begin_speaking()
                    self.on_event({"type": "state", "state": "speaking", "detail": "Speaking..."})
                pcm_bytes = self._np.asarray(samples, dtype=self._np.int16).tobytes()
                if self._audio_backend == "sounddevice":
                    with self._speak_lock:
                        out_stream = self._out_stream
                    if out_stream is None:
                        return
                    step = 4096  # ~93 ms at 22.05 kHz mono int16 for responsive barge-in
                    for offset in range(0, len(pcm_bytes), step):
                        if cancel_event is not None and cancel_event.is_set():
                            return
                        with self._speak_lock:
                            if self._out_stream is not out_stream:
                                return
                        try:
                            out_stream.write(pcm_bytes[offset:offset + step])
                        except Exception:
                            return
                    continue
                with self._speak_lock:
                    proc = self._play_proc
                if proc is None or proc.stdin is None or proc.poll() is not None:
                    return
                try:
                    proc.stdin.write(pcm_bytes)
                    proc.stdin.flush()
                except OSError:
                    return

    def finish_speaking(self, cancel_event: threading.Event | None = None) -> None:
        if self._audio_backend == "sounddevice":
            with self._speak_lock:
                out_stream = self._out_stream
            if out_stream is not None:
                try:
                    if cancel_event is not None and cancel_event.is_set():
                        out_stream.abort()
                    else:
                        out_stream.stop()
                except Exception:
                    pass
                try:
                    out_stream.close()
                except Exception:
                    pass
            with self._speak_lock:
                if self._out_stream is out_stream:
                    self._out_stream = None
                self._speaking.clear()
                self._last_stop_ts = time.perf_counter()
            return
        with self._speak_lock:
            proc = self._play_proc
        if proc is not None:
            try:
                if proc.stdin:
                    proc.stdin.close()
            except OSError:
                pass
            while proc.poll() is None and not (cancel_event is not None and cancel_event.is_set()):
                time.sleep(0.02)
        with self._speak_lock:
            if self._play_proc is proc:
                self._kill_play_locked()
            self._speaking.clear()
            self._last_stop_ts = time.perf_counter()

    def stop_speaking(self) -> None:
        with self._speak_lock:
            self._kill_play_locked()
            self._speaking.clear()
            self._last_stop_ts = time.perf_counter()

    def _kill_play_locked(self) -> None:
        if self._out_stream is not None:
            try:
                self._out_stream.abort()
            except Exception:
                pass
            try:
                self._out_stream.close()
            except Exception:
                pass
            self._out_stream = None
        if self._play_proc is not None:
            try:
                if self._play_proc.stdin:
                    self._play_proc.stdin.close()
            except Exception:
                pass
            try:
                self._play_proc.terminate()
                self._play_proc.wait(timeout=0.3)
            except Exception:
                try:
                    self._play_proc.kill()
                except Exception:
                    pass
            self._play_proc = None

    def _stt_loop(self) -> None:
        np = self._np
        lang = "en" if self.stt_model.endswith(".en") else None
        while self.running.is_set():
            item = self._utterance_q.get()
            if item is None:
                break
            if len(item) == 3:
                epoch, pcm, commit_id = item
            else:
                epoch, pcm = item
                commit_id = 0
            if epoch != self.get_epoch() or not self.can_process_utterance(commit_id):
                continue
            self.on_event({"type": "state", "state": "thinking", "detail": "Transcribing..."}, expected_epoch=epoch)
            arr = pcm.astype(np.float32) / 32768.0
            prompt = self.get_stt_prompt() or None
            segs, _ = self._stt.transcribe(
                arr,
                language=lang,
                beam_size=1,
                best_of=1,
                temperature=0.0,
                vad_filter=False,
                condition_on_previous_text=False,
                without_timestamps=True,
                initial_prompt=prompt,
            )
            text = " ".join(s.text.strip() for s in segs).strip()
            if epoch != self.get_epoch() or not self.can_process_utterance(commit_id):
                continue
            if not text or is_noise_hallucination(text):
                if commit_id:
                    self.finish_commit(commit_id)
                    self.on_event({"type": "state", "state": "paused", "detail": "Standby"}, expected_epoch=epoch)
                elif not self.paused.is_set():
                    self.on_event({"type": "state", "state": "listening", "detail": "Listening..."}, expected_epoch=epoch)
                continue
            if is_stop_command(text):
                self.on_barge_in()
                if commit_id:
                    self.finish_commit(commit_id)
                    self.on_event({"type": "state", "state": "paused", "detail": "Standby"}, expected_epoch=epoch)
                elif not self.paused.is_set():
                    self.on_event({"type": "state", "state": "listening", "detail": "Listening..."}, expected_epoch=epoch)
                continue
            self.on_utterance(text, epoch, commit_id)

    def _capture_loop(self) -> None:
        np = self._np
        assert self._vad is not None
        frame_samples = 512
        frame_bytes = frame_samples * 2
        frame_ms = 32.0
        min_rms = 10.0 ** (self.noise_gate_db / 20.0)
        noise_floor = min_rms * 0.5

        use_sd = self._audio_backend == "sounddevice"
        if use_sd:
            if self._sd is None:
                import sounddevice as sd
                self._sd = sd
            try:
                self._in_stream = self._sd.RawInputStream(
                    samplerate=16000, channels=1, dtype="int16", blocksize=frame_samples,
                )
                self._in_stream.start()
            except Exception as exc:
                self._capture_error = f"Could not open audio input device: {exc}"
                self._capture_failed.set()
                self.on_event({"type": "state", "state": "error", "detail": self._capture_error})
                return
        else:
            cmd = ["pw-record", "--raw", "--rate", "16000", "--channels", "1", "--format", "s16", "--latency", "20ms"]
            if self._aec_ready:
                cmd += ["--target", "linguaplay_aec_source"]
            cmd.append("-")

            try:
                self._rec_proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            except OSError as exc:
                self._capture_error = f"Could not start pw-record: {exc}"
                self._capture_failed.set()
                self.on_event({"type": "state", "state": "error", "detail": self._capture_error})
                return
            assert self._rec_proc.stdout is not None

        pre_roll: collections.deque[Any] = collections.deque(maxlen=12)
        in_speech = False
        last_epoch = self.get_epoch()
        speech_epoch = last_epoch
        speech_frames: list[Any] = []
        consec_speech = 0
        silence_ms = 0.0
        last_level_ts = 0.0
        peak_rms = 0.0

        start_prob = self.vad_threshold
        keep_prob = min(0.32, start_prob * 0.50)
        barge_prob = max(0.75, start_prob + 0.10)

        while self.running.is_set():
            epoch_before_read = self.get_epoch()
            if use_sd:
                stream = self._in_stream
                if stream is None:
                    break
                try:
                    data, _overflowed = stream.read(frame_samples)
                    raw = bytes(data)
                except Exception as exc:
                    if self.running.is_set():
                        self._capture_error = f"Audio capture stream ended unexpectedly: {exc}"
                        self._capture_ready.clear()
                        self._capture_failed.set()
                        self.on_event({"type": "state", "state": "error", "detail": self._capture_error})
                    break
            else:
                assert self._rec_proc is not None and self._rec_proc.stdout is not None
                raw = self._rec_proc.stdout.read(frame_bytes)
            if not raw or len(raw) < frame_bytes:
                if self.running.is_set():
                    self._capture_error = "Audio capture stream ended unexpectedly"
                    self._capture_ready.clear()
                    self._capture_failed.set()
                    self.on_event({"type": "state", "state": "error", "detail": self._capture_error})
                break
            if not self._capture_ready.is_set():
                self._capture_ready.set()
            cur_epoch = self.get_epoch()
            if cur_epoch != last_epoch or cur_epoch != epoch_before_read:
                last_epoch = cur_epoch
                pre_roll.clear()
                in_speech = False
                speech_frames.clear()
                consec_speech = 0
                silence_ms = 0.0
                self._vad.reset()
                continue
            if self.paused.is_set():
                commit_id = 0
                with self._commit_lock:
                    if self._commit_requested.is_set():
                        self._commit_requested.clear()
                        commit_id = self._active_commit
                if commit_id:
                    if in_speech and speech_frames and self.get_epoch() == speech_epoch:
                        full_audio = np.concatenate(speech_frames)
                        self.drain_queued_utterances()
                        self._utterance_q.put((speech_epoch, full_audio, commit_id))
                    elif consec_speech >= 2 and pre_roll:
                        full_audio = np.concatenate(list(pre_roll))
                        self.drain_queued_utterances()
                        self._utterance_q.put((cur_epoch, full_audio, commit_id))
                    else:
                        self.finish_commit(commit_id)
                        self.on_event({"type": "state", "state": "paused", "detail": "Standby"})
                pre_roll.clear()
                in_speech = False
                speech_frames.clear()
                consec_speech = 0
                silence_ms = 0.0
                self._vad.reset()
                continue

            frame = np.frombuffer(raw, dtype=np.int16).copy()
            f32 = frame.astype(np.float32) / 32768.0
            rms = float(np.sqrt(np.mean(f32 * f32)))
            speaking_now = self._speaking.is_set()
            in_echo_tail = (time.perf_counter() - self._last_stop_ts) < 0.25
            strict_guard = (speaking_now or in_echo_tail) and not in_speech

            prob = self._vad.step(f32)
            if not (speaking_now or in_speech) and prob < 0.20:
                noise_floor = 0.96 * noise_floor + 0.04 * min(rms, 0.05)

            peak_rms = max(peak_rms, rms)
            now = time.perf_counter()
            if now - last_level_ts >= 0.12:
                last_level_ts = now
                db = 20.0 * np.log10(max(peak_rms, 1e-5))
                norm = max(0.0, min(1.0, (db + 55.0) / 48.0))
                peak_rms = 0.0
                self.on_event({"type": "level", "level": round(norm, 3)})

            if speaking_now and not self.allow_barge_in:
                pre_roll.clear()
                consec_speech = 0
                continue

            if not in_speech:
                pre_roll.append(frame)
                boost = self.barge_in_boost if strict_guard else 1.0
                gate = max(min_rms, noise_floor * 2.0) * boost
                need_prob = barge_prob if strict_guard else start_prob
                need_frames = 9 if strict_guard else 6
                if prob >= need_prob and rms >= gate:
                    consec_speech += 1
                    if consec_speech >= need_frames:
                        if self.get_epoch() != epoch_before_read:
                            pre_roll.clear()
                            consec_speech = 0
                            self._vad.reset()
                            continue
                        if speaking_now and self.allow_barge_in:
                            self.on_barge_in()
                        in_speech = True
                        speech_epoch = epoch_before_read
                        silence_ms = 0.0
                        consec_speech = 0
                        speech_frames = list(pre_roll)
                        pre_roll.clear()
                        self.on_event({"type": "state", "state": "hearing", "detail": "Listening to you..."}, expected_epoch=speech_epoch)
                else:
                    consec_speech = 0
            else:
                if self.get_epoch() != speech_epoch:
                    in_speech = False
                    speech_frames = []
                    silence_ms = 0.0
                    consec_speech = 0
                    self._vad.reset()
                    continue
                speech_frames.append(frame)
                keep_gate = max(min_rms, noise_floor * 2.0) * 0.65
                if prob >= keep_prob and rms >= keep_gate:
                    silence_ms = 0.0
                else:
                    silence_ms += frame_ms
                if silence_ms >= self.end_pause_ms or len(speech_frames) * frame_ms >= 25000.0:
                    trim = max(0, int((silence_ms - 160.0) / frame_ms))
                    if trim > 0 and len(speech_frames) > trim + 8:
                        speech_frames = speech_frames[:-trim]
                    full_audio = np.concatenate(speech_frames)
                    in_speech = False
                    speech_frames = []
                    silence_ms = 0.0
                    consec_speech = 0
                    self._vad.reset()
                    self.drain_queued_utterances()
                    self._utterance_q.put((speech_epoch, full_audio, 0))

    def shutdown(self) -> None:
        self.running.clear()
        self.stop_speaking()
        if self._in_stream is not None:
            try:
                self._in_stream.abort()
            except Exception:
                pass
            try:
                self._in_stream.close()
            except Exception:
                pass
            self._in_stream = None
        if self._rec_proc is not None:
            try:
                self._rec_proc.terminate()
                self._rec_proc.wait(timeout=1.0)
            except Exception:
                try:
                    self._rec_proc.kill()
                except Exception:
                    pass
            self._rec_proc = None
        self._stop_aec()
        try:
            self._utterance_q.put_nowait(None)
        except queue.Full:
            pass


# ---------------------------------------------------------------------------
# Pure-stdlib RFC 6455 WebSocket + HTTP (/health) Asyncio Server
# ---------------------------------------------------------------------------

def _ws_encode_frame(payload: bytes, opcode: int = 0x1) -> bytes:
    header = bytearray([0x80 | (opcode & 0x0F)])
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126)
        header.extend(struct.pack("!H", n))
    else:
        header.append(127)
        header.extend(struct.pack("!Q", n))
    return bytes(header) + payload


async def _ws_read_frame(reader: asyncio.StreamReader, max_bytes: int = 262144) -> tuple[int, bytes] | None:
    try:
        head = await reader.readexactly(2)
    except (asyncio.IncompleteReadError, ConnectionError):
        return None
    b1, b2 = head[0], head[1]
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    length = b2 & 0x7F
    if length == 126:
        length = struct.unpack("!H", await reader.readexactly(2))[0]
    elif length == 127:
        length = struct.unpack("!Q", await reader.readexactly(8))[0]
    if length > max_bytes:
        raise ValueError("WebSocket frame exceeds size limit")
    mask = await reader.readexactly(4) if masked else b""
    data = await reader.readexactly(length) if length else b""
    if masked and data:
        data = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
    return opcode, data


class VoiceAgentServer:
    """Hosts HTTP /health and WebSocket /ws for LinguaPlay extensions."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 8787,
        llm_url: str = "http://127.0.0.1:8080/v1",
        llm_model: str = "local-llm",
        llm_key: str = "",
        llm_timeout: float = 25.0,
        enable_audio: bool = True,
        models_dir: Path | None = None,
        piper_model: str | None = None,
        stt_model: str = "tiny.en",
        cpu_threads: int = 4,
        vad_threshold: float = 0.65,
        noise_gate_db: float = -44.0,
        end_pause_ms: int = 1100,
        barge_in_boost: float = 2.0,
        allow_barge_in: bool = True,
        allowed_origins: set[str] | None = None,
        inference_profile: str | None = None,
        ctx_size: int | None = None,
    ):
        self.host = host
        self.port = port
        self.llm = OpenAICompatClient(llm_url, llm_model, api_key=llm_key, timeout=llm_timeout)
        self.session = TutorSession(self.llm)
        self.enable_audio = enable_audio
        self.allowed_origins = allowed_origins or set()
        self.inference_profile = inference_profile
        self.ctx_size = ctx_size

        self.loop: asyncio.AbstractEventLoop | None = None
        self.server: asyncio.AbstractServer | None = None
        self._clients: set[asyncio.StreamWriter] = set()
        self._owner: asyncio.StreamWriter | None = None
        self._state = "idle"
        self._detail = "Ready"
        self._epoch_lock = threading.Lock()
        self._session_epoch = 0
        self._active_turn_cancel: threading.Event | None = None
        self._turn_lock = threading.Lock()
        self._pending_tools: dict[str, tuple[threading.Event, dict[str, Any], asyncio.StreamWriter | None]] = {}
        self._tool_seq = 0
        self._audio: LeanAudioEngine | None = None

        if enable_audio:
            self._audio = LeanAudioEngine(
                models_dir=models_dir,
                piper_model=piper_model,
                stt_model=stt_model,
                cpu_threads=cpu_threads,
                vad_threshold=vad_threshold,
                noise_gate_db=noise_gate_db,
                end_pause_ms=end_pause_ms,
                barge_in_boost=barge_in_boost,
                allow_barge_in=allow_barge_in,
                on_event=self._emit_owner_threadsafe,
                on_utterance=self._handle_utterance_async,
                on_barge_in=self._interrupt_turn,
                get_stt_prompt=lambda: build_stt_prompt(self.session.context),
                get_epoch=self._get_epoch,
            )

    def _get_epoch(self) -> int:
        with self._epoch_lock:
            return self._session_epoch

    def _bump_epoch(self) -> int:
        with self._epoch_lock:
            self._session_epoch += 1
            return self._session_epoch

    def _emit_owner_threadsafe(
        self,
        event: dict[str, Any],
        expected_owner: asyncio.StreamWriter | None = None,
        expected_epoch: int | None = None,
    ) -> None:
        with self._epoch_lock:
            cur_epoch = self._session_epoch
            cur_owner = self._owner
        if expected_epoch is not None and expected_epoch != cur_epoch:
            return
        owner = cur_owner if expected_owner is None else expected_owner
        epoch = cur_epoch if expected_epoch is None else expected_epoch
        if self.loop and not self.loop.is_closed():
            asyncio.run_coroutine_threadsafe(self._send_to_owner_if_current(event, owner, epoch), self.loop)

    async def _send_to_owner_if_current(
        self,
        event: dict[str, Any],
        expected_owner: asyncio.StreamWriter | None,
        expected_epoch: int,
    ) -> None:
        if expected_owner is None or self._owner is not expected_owner or self._get_epoch() != expected_epoch:
            return
        await self._send_to_owner(event)

    def _release_owner(self, writer: asyncio.StreamWriter) -> None:
        with self._epoch_lock:
            if self._owner is not writer:
                return
            self._owner = None
        self._interrupt_turn(invalidate_session=True)
        if self._audio:
            self._audio.set_listening(False)

    async def _send_to_writer(self, writer: asyncio.StreamWriter | None, event: dict[str, Any]) -> bool:
        if writer is None:
            return False
        frame = _ws_encode_frame(json.dumps(event, ensure_ascii=False).encode("utf-8"))
        try:
            writer.write(frame)
            await writer.drain()
            return True
        except Exception:
            self._clients.discard(writer)
            self._release_owner(writer)
            return False

    async def _send_to_owner(self, event: dict[str, Any]) -> None:
        if (
            self._audio
            and not self._audio.is_audio_available
            and event.get("type") == "state"
            and event.get("state") in {"listening", "hearing", "thinking", "speaking"}
        ):
            event = {"type": "state", "state": "error", "detail": self._audio._capture_error or "Audio capture unavailable"}
        if event.get("type") == "state":
            self._state = str(event.get("state", self._state))
            self._detail = str(event.get("detail", ""))
        await self._send_to_writer(self._owner, event)

    async def _send_tool_call_if_active(
        self,
        expected_owner: asyncio.StreamWriter,
        expected_epoch: int,
        cancel_event: threading.Event,
        call_id: str,
        name: str,
        arguments: dict[str, Any],
        done_event: threading.Event,
    ) -> None:
        if cancel_event.is_set() or self._owner is not expected_owner or self._get_epoch() != expected_epoch:
            done_event.set()
            return
        sent = await self._send_to_writer(
            expected_owner,
            {"type": "tool_call", "id": call_id, "name": name, "arguments": arguments},
        )
        if not sent:
            done_event.set()

    def _interrupt_turn(self, invalidate_session: bool = False) -> None:
        with self._epoch_lock:
            if invalidate_session:
                self._session_epoch += 1
            cancel = self._active_turn_cancel
            if cancel is not None:
                cancel.set()
        for cid, (ev, _, _) in list(self._pending_tools.items()):
            ev.set()
        if self._audio:
            self._audio.stop_speaking()

    def _dispatch_tool_to_browser(
        self,
        name: str,
        arguments: dict[str, Any],
        expected_owner: asyncio.StreamWriter | None,
        expected_epoch: int,
        cancel_event: threading.Event,
    ) -> dict[str, Any] | None:
        if cancel_event.is_set() or expected_owner is None:
            return None
        if self._owner is not expected_owner or self._get_epoch() != expected_epoch:
            return None
        if not self.loop or self.loop.is_closed():
            return None
        self._tool_seq += 1
        call_id = f"tool_{self._tool_seq}"
        ev = threading.Event()
        box: dict[str, Any] = {}
        self._pending_tools[call_id] = (ev, box, expected_owner)
        asyncio.run_coroutine_threadsafe(
            self._send_tool_call_if_active(expected_owner, expected_epoch, cancel_event, call_id, name, arguments, ev),
            self.loop,
        )
        ev.wait(timeout=10.0)
        self._pending_tools.pop(call_id, None)
        if cancel_event.is_set() or self._owner is not expected_owner or self._get_epoch() != expected_epoch:
            return None
        return box.get("result")

    def _handle_utterance_async(self, text: str, epoch: int | None = None, commit_id: int = 0) -> None:
        target_epoch = self._get_epoch() if epoch is None else epoch
        threading.Thread(target=self._run_utterance_worker, args=(text, target_epoch, commit_id), daemon=True).start()

    def _run_utterance_worker(self, text: str, epoch: int, commit_id: int = 0) -> None:
        with self._turn_lock:
            turn_cancel = threading.Event()
            with self._epoch_lock:
                turn_owner = self._owner
                if epoch != self._session_epoch or turn_owner is None:
                    return
                if self._audio and not self._audio.can_process_utterance(commit_id):
                    return
                self._active_turn_cancel = turn_cancel
            self._emit_owner_threadsafe(
                {"type": "state", "state": "thinking", "detail": f"Thinking: {text[:60]}"},
                expected_owner=turn_owner,
                expected_epoch=epoch,
            )
            try:
                on_clause = (
                    (lambda clause: self._audio.speak_clause(clause, cancel_event=turn_cancel))
                    if self._audio else None
                )
                outcome = self.session.run_turn(
                    user_text=text,
                    on_clause=on_clause,
                    on_tool_call=lambda n, a: self._dispatch_tool_to_browser(n, a, turn_owner, epoch, turn_cancel),
                    cancel_event=turn_cancel,
                )
                if self._audio and not turn_cancel.is_set():
                    self._audio.finish_speaking(cancel_event=turn_cancel)
                if not turn_cancel.is_set() and epoch == self._get_epoch():
                    self._emit_owner_threadsafe({
                        "type": "turn",
                        "user": outcome.user,
                        "assistant": outcome.assistant,
                        "toolCalls": outcome.tool_calls,
                        "ttfaMs": outcome.ttfa_ms,
                    }, expected_owner=turn_owner, expected_epoch=epoch)
            except Exception as exc:
                if not turn_cancel.is_set() and epoch == self._get_epoch():
                    self._emit_owner_threadsafe(
                        {"type": "state", "state": "error", "detail": str(exc)[:180]},
                        expected_owner=turn_owner,
                        expected_epoch=epoch,
                    )
                return
            finally:
                if turn_cancel.is_set() and self._audio:
                    self._audio.stop_speaking()
                if commit_id and self._audio:
                    self._audio.finish_commit(commit_id)
                with self._epoch_lock:
                    if self._active_turn_cancel is turn_cancel:
                        self._active_turn_cancel = None

            if epoch != self._get_epoch():
                return
            if self._audio:
                if not self._audio.is_audio_available:
                    next_state = "error"
                    next_detail = self._audio._capture_error or "Audio capture unavailable"
                elif self._audio.paused.is_set():
                    next_state, next_detail = "paused", ("Standby" if commit_id else "Mic muted")
                else:
                    next_state, next_detail = "listening", "Listening..."
            else:
                next_state, next_detail = "listening", "Ready"
            self._emit_owner_threadsafe(
                {"type": "state", "state": next_state, "detail": next_detail},
                expected_owner=turn_owner,
                expected_epoch=epoch,
            )

    async def _handle_connection(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=5.0)
        except Exception:
            writer.close()
            return

        lines = raw_head.decode("latin1").split("\r\n")
        if not lines:
            writer.close()
            return
        parts = lines[0].split(" ")
        if len(parts) < 2:
            writer.close()
            return
        method, target = parts[0].upper(), parts[1]
        path = urllib.parse.urlparse(target).path
        headers: dict[str, str] = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        origin = headers.get("origin")
        if not is_allowed_origin(origin, self.allowed_origins):
            writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            await writer.drain()
            writer.close()
            return

        cors = f"Access-Control-Allow-Origin: {origin}\r\n" if origin else ""

        if method == "OPTIONS" and path in {"/health", "/v1/models", "/v1/chat/completions"}:
            resp = (
                f"HTTP/1.1 204 No Content\r\n"
                f"{cors}"
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                "Content-Length: 0\r\nConnection: close\r\n\r\n"
            ).encode("latin1")
            writer.write(resp)
            await writer.drain()
            writer.close()
            return

        if method == "GET" and path == "/health":
            health_obj: dict[str, Any] = {
                "ok": True,
                "service": "linguaplay-voice-agent",
                "state": self._state,
                "detail": self._detail,
                "audio": bool(self._audio and self._audio.is_audio_available),
                "llmUrl": self.llm.base_url,
                "llmModel": self.llm.model,
                "localChat": True,
            }
            if self.inference_profile:
                health_obj["inferenceProfile"] = self.inference_profile
            if self.ctx_size:
                health_obj["ctxSize"] = self.ctx_size
            payload = json.dumps(health_obj).encode("utf-8")
            resp = (
                f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                f"{cors}Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n"
            ).encode("latin1") + payload
            writer.write(resp)
            await writer.drain()
            writer.close()
            return

        if method == "GET" and path == "/v1/models":
            payload = json.dumps({
                "object": "list",
                "data": [{"id": self.llm.model, "object": "model"}],
            }).encode("utf-8")
            resp = (
                f"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                f"{cors}Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n"
            ).encode("latin1") + payload
            writer.write(resp)
            await writer.drain()
            writer.close()
            return

        if method == "POST" and path == "/v1/chat/completions":
            await self._handle_chat_completions(reader, writer, headers, cors)
            return

        if method == "GET" and path == "/ws" and headers.get("upgrade", "").lower() == "websocket":
            key = headers.get("sec-websocket-key", "")
            if not key:
                writer.write(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n")
                await writer.drain()
                writer.close()
                return
            accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("latin1")).digest()).decode("latin1")
            handshake = (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            ).encode("latin1")
            writer.write(handshake)
            await writer.drain()
            await self._serve_ws(reader, writer)
            return

        writer.write(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        await writer.drain()
        writer.close()

    async def _send_json_response(
        self, writer: asyncio.StreamWriter, status: int, reason: str, payload: bytes, cors: str
    ) -> None:
        resp = (
            f"HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\n"
            f"{cors}Content-Length: {len(payload)}\r\nConnection: close\r\n\r\n"
        ).encode("latin1") + payload
        writer.write(resp)
        await writer.drain()
        writer.close()

    async def _handle_chat_completions(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
        headers: dict[str, str],
        cors: str,
    ) -> None:
        try:
            content_length = int(headers.get("content-length", ""))
        except ValueError:
            err = json.dumps({"error": {"message": "Missing or invalid Content-Length"}}).encode("utf-8")
            await self._send_json_response(writer, 400, "Bad Request", err, cors)
            return
        if content_length <= 0 or content_length > 262144:
            status, reason = (413, "Payload Too Large") if content_length > 262144 else (400, "Bad Request")
            err = json.dumps({"error": {"message": "Invalid chat completions payload size"}}).encode("utf-8")
            await self._send_json_response(writer, status, reason, err, cors)
            return
        try:
            raw_body = await asyncio.wait_for(reader.readexactly(content_length), timeout=10.0)
            req_json = json.loads(raw_body.decode("utf-8"))
        except Exception:
            err = json.dumps({"error": {"message": "Invalid JSON body"}}).encode("utf-8")
            await self._send_json_response(writer, 400, "Bad Request", err, cors)
            return

        messages = req_json.get("messages") if isinstance(req_json, dict) else None
        if (
            not isinstance(messages, list)
            or not messages
            or not all(
                isinstance(m, dict)
                and m.get("role") in {"system", "user", "assistant"}
                and isinstance(m.get("content"), str)
                for m in messages
            )
        ):
            err = json.dumps({"error": {"message": "Invalid chat messages"}}).encode("utf-8")
            await self._send_json_response(writer, 400, "Bad Request", err, cors)
            return

        response_format = req_json.get("response_format") if isinstance(req_json.get("response_format"), dict) else None
        temperature = req_json.get("temperature")
        max_tokens = req_json.get("max_completion_tokens") or req_json.get("max_tokens")
        if not isinstance(max_tokens, int):
            max_tokens = None

        try:
            status, upstream_body = await asyncio.to_thread(
                self.llm.complete_chat,
                messages,
                response_format=response_format,
                temperature=temperature,
                max_tokens=max_tokens,
            )
        except Exception as exc:
            err = json.dumps({"error": {"message": f"Local model request failed: {exc}"}}).encode("utf-8")
            await self._send_json_response(writer, 502, "Bad Gateway", err, cors)
            return

        reason = "OK" if status == 200 else "Error"
        await self._send_json_response(writer, status, reason, upstream_body, cors)

    async def _claim_owner(self, writer: asyncio.StreamWriter) -> None:
        with self._epoch_lock:
            prev = self._owner
            if prev is writer:
                return
            self._owner = writer
        self._interrupt_turn(invalidate_session=True)
        self.session.update_context({})
        if prev is not None:
            await self._send_to_writer(prev, {"type": "state", "state": "paused", "detail": "Live active in another tab"})

    async def _serve_ws(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._clients.add(writer)
        with self._epoch_lock:
            if self._owner is None:
                self._owner = writer
            is_owner = self._owner is writer
        try:
            audio_ok = bool(self._audio and self._audio.is_audio_available)
            if self._audio and not audio_ok:
                initial_state = "error"
                initial_detail = self._audio._capture_error or "Audio capture unavailable"
            elif not is_owner:
                initial_state, initial_detail = "paused", "Connected"
            elif not self._audio:
                initial_state, initial_detail = "listening", "Connected"
            else:
                initial_state = "paused" if self._audio.paused.is_set() else "listening"
                initial_detail = "Connected"
            hello = {"type": "state", "state": initial_state, "detail": initial_detail, "audio": audio_ok}
            writer.write(_ws_encode_frame(json.dumps(hello).encode("utf-8")))
            await writer.drain()

            while True:
                frame = await _ws_read_frame(reader)
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x8:  # close
                    writer.write(_ws_encode_frame(b"", opcode=0x8))
                    await writer.drain()
                    break
                if opcode == 0x9:  # ping
                    writer.write(_ws_encode_frame(payload, opcode=0xA))
                    await writer.drain()
                    continue
                if opcode != 0x1:
                    continue
                try:
                    msg = json.loads(payload.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError):
                    continue
                if not isinstance(msg, dict):
                    continue
                await self._handle_ws_message(msg, writer)
        except Exception:
            pass
        finally:
            self._clients.discard(writer)
            self._release_owner(writer)
            try:
                writer.close()
            except Exception:
                pass

    async def _handle_ws_message(self, msg: dict[str, Any], writer: asyncio.StreamWriter) -> None:
        mtype = msg.get("type")
        if mtype == "ping":
            writer.write(_ws_encode_frame(json.dumps({"type": "pong"}).encode("utf-8")))
            await writer.drain()
        elif mtype == "context":
            if writer is self._owner:
                self.session.update_context(msg.get("context") if isinstance(msg.get("context"), dict) else msg)
        elif mtype == "tool_result":
            cid = str(msg.get("id") or "")
            pending = self._pending_tools.get(cid)
            if pending and pending[2] is writer:
                ev, box, _ = pending
                box["result"] = {
                    "ok": bool(msg.get("ok")),
                    "spoken": clamp_str(msg.get("spoken"), 120),
                    "result": clamp_str(msg.get("result"), 240),
                }
                ev.set()
        elif mtype == "utterance":
            text = clamp_str(msg.get("text"), 500)
            if text and writer is self._owner:
                self._handle_utterance_async(text, self._get_epoch())
        elif mtype == "cmd":
            cmd = msg.get("cmd")
            if cmd in {"start", "resume"}:
                was_owner = writer is self._owner
                await self._claim_owner(writer)
                if was_owner and self._active_turn_cancel is not None:
                    self._interrupt_turn(invalidate_session=False)
                if self._audio:
                    self._audio.set_listening(True)
                else:
                    await self._send_to_owner({"type": "state", "state": "listening", "detail": "Listening..."})
            elif cmd == "standby":
                await self._claim_owner(writer)
                if self._audio:
                    self._audio.set_listening(False, detail="Standby")
                else:
                    await self._send_to_owner({"type": "state", "state": "paused", "detail": "Standby"})
            elif cmd == "commit_and_pause":
                if writer is self._owner:
                    if self._audio:
                        self._audio.commit_and_pause()
                    else:
                        await self._send_to_owner({"type": "state", "state": "paused", "detail": "Standby"})
            elif cmd == "pause":
                if writer is self._owner:
                    self._interrupt_turn(invalidate_session=True)
                    if self._audio:
                        self._audio.set_listening(False)
                    else:
                        await self._send_to_owner({"type": "state", "state": "paused", "detail": "Mic muted"})
            elif cmd == "stop_speaking":
                if writer is self._owner:
                    self._interrupt_turn(invalidate_session=True)
                    await self._send_to_owner({"type": "state", "state": "listening", "detail": "Listening..."})
            elif cmd == "reset_history":
                if writer is self._owner:
                    self._interrupt_turn(invalidate_session=True)
                    self.session.reset_history()
                    await self._send_to_owner({"type": "cleared"})

    async def start_async(self) -> int:
        self.loop = asyncio.get_running_loop()
        if self._audio:
            await asyncio.to_thread(self._audio.start)
        self.server = await asyncio.start_server(self._handle_connection, self.host, self.port)
        sockets = self.server.sockets or []
        if sockets:
            self.port = sockets[0].getsockname()[1]
        self._state = "paused" if self._audio else "idle"
        self._detail = "Ready"
        return self.port

    async def stop_async(self) -> None:
        self._interrupt_turn()
        if self._audio:
            self._audio.shutdown()
        for w in list(self._clients):
            try:
                w.close()
            except Exception:
                pass
        self._clients.clear()
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()
            self.server = None


def _detect_physical_cores(logical_cpus: int) -> int:
    """Estimate physical CPU cores using pure stdlib without spawning tools."""
    if sys.platform.startswith("linux"):
        try:
            cpuinfo = Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="replace")
            pairs: set[tuple[str, str]] = set()
            phys_id = "0"
            core_id: str | None = None
            for line in cpuinfo.splitlines():
                if not line.strip():
                    if core_id is not None:
                        pairs.add((phys_id, core_id))
                    phys_id, core_id = "0", None
                    continue
                key, _, val = line.partition(":")
                key, val = key.strip(), val.strip()
                if key == "physical id":
                    phys_id = val
                elif key == "core id":
                    core_id = val
            if core_id is not None:
                pairs.add((phys_id, core_id))
            if pairs:
                return max(1, len(pairs))
        except OSError:
            pass
    return max(1, logical_cpus // 2 if logical_cpus >= 4 else logical_cpus)


def _detect_ram_gb() -> tuple[float | None, float | None]:
    """Return (total_gb, available_gb) on Linux and Windows using stdlib."""
    if sys.platform.startswith("linux"):
        try:
            meminfo = Path("/proc/meminfo").read_text(encoding="utf-8", errors="replace")
            vals: dict[str, int] = {}
            for line in meminfo.splitlines():
                parts = line.split()
                if len(parts) >= 2 and parts[0].endswith(":"):
                    try:
                        vals[parts[0][:-1]] = int(parts[1])
                    except ValueError:
                        pass
            total_kb = vals.get("MemTotal")
            avail_kb = vals.get("MemAvailable", vals.get("MemFree"))
            total_gb = round(total_kb / (1024 * 1024), 2) if total_kb else None
            avail_gb = round(avail_kb / (1024 * 1024), 2) if avail_kb else None
            return total_gb, avail_gb
        except OSError:
            return None, None
    if sys.platform == "win32":
        try:
            class _MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = _MemoryStatusEx()
            stat.dwLength = ctypes.sizeof(_MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                gb = 1024 ** 3
                return round(stat.ullTotalPhys / gb, 2), round(stat.ullAvailPhys / gb, 2)
        except Exception:
            pass
    return None, None


def _detect_gpu_backend(llama_server: Path | None) -> str | None:
    """Detect GPU backend libraries beside llama-server without executing it."""
    if llama_server is not None:
        try:
            names = [p.name.lower() for p in llama_server.parent.iterdir()]
            for backend in ("vulkan", "cuda", "hip", "sycl", "metal"):
                if any(f"ggml-{backend}" in name for name in names):
                    return backend
        except OSError:
            pass
    if sys.platform == "darwin" and platform.machine().lower() in {"arm64", "aarch64"}:
        return "metal"
    return None


def detect_device_specs(llama_server: Path | None = None) -> dict[str, Any]:
    """Collect host CPU, RAM, and llama.cpp backend capabilities in <10 ms."""
    logical = max(1, os.cpu_count() or 4)
    physical = _detect_physical_cores(logical)
    ram_total, ram_avail = _detect_ram_gb()
    return {
        "os": sys.platform,
        "arch": platform.machine().lower(),
        "logicalCpus": logical,
        "physicalCores": physical,
        "ramTotalGb": ram_total,
        "ramAvailableGb": ram_avail,
        "gpuBackend": _detect_gpu_backend(llama_server),
    }


def resolve_inference_plan(
    profile: str,
    specs: dict[str, Any],
    *,
    ctx_size: int | None = None,
    threads: int | None = None,
    gpu_layers: int | None = None,
    kv_quant: str | None = None,
    reasoning: str = "off",
) -> dict[str, Any]:
    """Map a named serving profile and device specs to llama-server flags."""
    if profile not in INFERENCE_PROFILES:
        raise ValueError(f"Unknown inference profile: {profile}")
    if kv_quant is not None and kv_quant not in ("f16", "q8_0"):
        raise ValueError(f"Unsupported kv_quant: {kv_quant}")
    if reasoning not in ("off", "on", "auto"):
        raise ValueError(f"Unsupported reasoning mode: {reasoning}")
    phys = max(1, min(int(specs.get("physicalCores") or 4), 8))
    ram = specs.get("ramTotalGb")
    gpu_backend = specs.get("gpuBackend")
    has_gpu = bool(gpu_backend)

    if profile == "auto":
        chosen_threads = phys
        chosen_ctx = 2048 if (ram is None or float(ram) < 11.0) else 4096
        # On CPU, q8_0 KV cache adds prefill dequant/quant overhead; only enable below ~6.5 GiB.
        chosen_kv = "q8_0" if (ram is not None and float(ram) < 6.5 and not has_gpu) else "f16"
        chosen_ngl: int | None = 99 if has_gpu else None
    elif profile == "cpu-fast":
        chosen_threads = phys
        chosen_ctx = 2048
        chosen_kv = "f16"
        chosen_ngl = 0 if has_gpu else None
    elif profile == "low-ram":
        chosen_threads = phys
        chosen_ctx = 1536
        chosen_kv = "q8_0"
        chosen_ngl = 0 if has_gpu else None
    elif profile == "balanced":
        chosen_threads = phys
        chosen_ctx = 4096
        chosen_kv = "f16"
        chosen_ngl = 99 if has_gpu else None
    else:  # "gpu"
        chosen_threads = min(phys, 4)
        chosen_ctx = 4096
        chosen_kv = "f16"
        chosen_ngl = 99

    if threads is not None:
        chosen_threads = max(1, min(int(threads), 32))
    if ctx_size is not None:
        chosen_ctx = max(512, min(int(ctx_size), 32768))
    if gpu_layers is not None:
        chosen_ngl = max(0, int(gpu_layers))
    if kv_quant is not None:
        chosen_kv = kv_quant

    return {
        "profile": profile,
        "ctxSize": chosen_ctx,
        "threads": chosen_threads,
        "threadsBatch": chosen_threads,
        "flashAttn": "on",
        "kvQuant": chosen_kv,
        "gpuLayers": chosen_ngl,
        "gpuBackend": gpu_backend,
        "reasoning": reasoning,
    }


def build_llama_server_command(
    llama_server: Path,
    model_path: Path,
    port: int,
    plan: dict[str, Any],
) -> list[str]:
    """Construct the llama-server CLI invocation from a resolved inference plan."""
    cmd = [
        str(llama_server),
        "--model", str(model_path),
        "--host", "127.0.0.1",
        "--port", str(port),
        "--alias", LOCAL_MODEL_ALIAS,
        "--ctx-size", str(plan["ctxSize"]),
        "--parallel", "1",
        "--threads", str(plan["threads"]),
        "--threads-batch", str(plan["threadsBatch"]),
        "--flash-attn", str(plan["flashAttn"]),
        "--jinja",
        "--reasoning", str(plan["reasoning"]),
        "--no-webui",
        "--no-warmup",
    ]
    if plan.get("kvQuant") and plan["kvQuant"] != "f16":
        cmd += ["--cache-type-k", str(plan["kvQuant"]), "--cache-type-v", str(plan["kvQuant"])]
    if plan.get("gpuLayers") is not None:
        cmd += ["--n-gpu-layers", str(plan["gpuLayers"])]
    return cmd


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="LinguaPlay lean local live voice agent service")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8787)
    p.add_argument("--llm-url", default=os.environ.get("LINGUAPLAY_AGENT_LLM_URL", "http://127.0.0.1:8080/v1"))
    p.add_argument("--llm-model", default=os.environ.get("LINGUAPLAY_AGENT_LLM_MODEL", "local-llm"))
    p.add_argument("--llm-key", default=os.environ.get("LINGUAPLAY_AGENT_LLM_KEY", ""))
    p.add_argument("--local-model", type=Path, help="Launch a private llama-server with this GGUF")
    p.add_argument("--llama-server", type=Path, help="llama-server executable (default: search PATH)")
    p.add_argument("--llama-port", type=int, default=8081, help="Loopback port for the managed llama-server")
    p.add_argument("--inference-profile", choices=INFERENCE_PROFILES, default="auto",
                   help="Device-aware llama-server serving profile (default: auto)")
    p.add_argument("--ctx-size", type=int, default=None, help="Override managed llama-server context window")
    p.add_argument("--llama-threads", type=int, default=None, help="Override managed llama-server CPU threads")
    p.add_argument("--gpu-layers", type=int, default=None, help="Override managed llama-server -ngl layer offload")
    p.add_argument("--kv-quant", choices=("f16", "q8_0"), default=None, help="Override managed llama-server KV cache precision")
    p.add_argument("--reasoning", choices=("off", "on", "auto"), default="off",
                   help="Control thinking tokens on Qwen3/3.5 models (default: off)")
    p.add_argument("--inspect-device", action="store_true",
                   help="Print detected hardware specs and inference profile plans, then exit")
    p.add_argument("--models-dir", type=Path, default=None)
    p.add_argument("--piper-model", default=None)
    p.add_argument("--stt-model", default="tiny.en")
    p.add_argument("--cpu-threads", type=int, default=4)
    p.add_argument("--vad-threshold", type=float, default=0.65)
    p.add_argument("--noise-gate-db", type=float, default=-44.0)
    p.add_argument("--end-pause-ms", type=int, default=1100)
    p.add_argument("--barge-in-boost", type=float, default=2.0)
    p.add_argument("--no-barge-in", action="store_true")
    p.add_argument("--no-audio", action="store_true", help="Run WebSocket/LLM service without PipeWire mic/TTS")
    p.add_argument("--allowed-origin", action="append", default=[])
    args = p.parse_args(argv)
    llama_bin_name = "llama-server.exe" if sys.platform == "win32" else "llama-server"
    if args.inspect_device:
        if args.llama_server:
            args.llama_server = args.llama_server.expanduser().resolve()
        else:
            found = shutil.which(llama_bin_name) or shutil.which("llama-server")
            args.llama_server = Path(found).expanduser().resolve() if found else None
        return args
    if args.local_model:
        args.local_model = args.local_model.expanduser().resolve()
        if not args.local_model.is_file():
            p.error("--local-model must point to a GGUF file")
        executable = args.llama_server or shutil.which(llama_bin_name) or shutil.which("llama-server")
        args.llama_server = Path(executable).expanduser().resolve() if executable else None
        if not args.llama_server or not args.llama_server.is_file() or not os.access(args.llama_server, os.X_OK):
            p.error("Install llama-server or provide an executable with --llama-server")
        if args.llama_port == args.port or not 1 <= args.llama_port <= 65535:
            p.error("--llama-port must be a valid port distinct from --port")
    return args


def local_llm_ready(port: int, key: str) -> bool:
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
    try:
        connection.request("GET", "/v1/models", headers={"Authorization": f"Bearer {key}"})
        response = connection.getresponse()
        if response.status != 200:
            return False
        data = json.loads(response.read(65536))
        return any(model.get("id") == LOCAL_MODEL_ALIAS for model in data.get("data", []))
    except (OSError, ValueError, AttributeError, TypeError, http.client.HTTPException):
        return False
    finally:
        connection.close()


@asynccontextmanager
async def managed_llm(args: argparse.Namespace, stop: asyncio.Event):
    if not args.local_model:
        yield None
        return
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", args.llama_port))
        except OSError as error:
            raise RuntimeError(f"Local model port {args.llama_port} is in use. Choose another --llama-port.") from error

    args.llm_key = secrets.token_urlsafe(32)
    args.llm_url = f"http://127.0.0.1:{args.llama_port}/v1"
    args.llm_model = LOCAL_MODEL_ALIAS
    env = {**os.environ, "LLAMA_API_KEY": args.llm_key}
    library_dirs = [str(args.llama_server.parent)]
    if sys.platform == "win32":
        if env.get("PATH"):
            library_dirs.append(env["PATH"])
        env["PATH"] = os.pathsep.join(library_dirs)
    else:
        if env.get("LD_LIBRARY_PATH"):
            library_dirs.append(env["LD_LIBRARY_PATH"])
        env["LD_LIBRARY_PATH"] = os.pathsep.join(library_dirs)
    popen_extra: dict[str, Any] = {}
    if sys.platform == "win32":
        popen_extra["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    specs = detect_device_specs(args.llama_server)
    plan = resolve_inference_plan(
        args.inference_profile,
        specs,
        ctx_size=args.ctx_size,
        threads=args.llama_threads,
        gpu_layers=args.gpu_layers,
        kv_quant=args.kv_quant,
        reasoning=args.reasoning,
    )
    args.resolved_inference_profile = plan["profile"]
    args.resolved_ctx_size = plan["ctxSize"]
    llama_cmd = build_llama_server_command(args.llama_server, args.local_model, args.llama_port, plan)
    print(
        f"[LinguaPlay Voice Agent] Local LLM profile={plan['profile']} ctx={plan['ctxSize']} "
        f"threads={plan['threads']} fa={plan['flashAttn']} kv={plan['kvQuant']} "
        f"gpu={plan['gpuBackend'] or 'cpu'} ngl={plan['gpuLayers']}",
        flush=True,
    )
    process = await asyncio.create_subprocess_exec(
        *llama_cmd,
        env=env, stdin=subprocess.DEVNULL, **popen_extra,
    )
    try:
        deadline = time.monotonic() + LOCAL_MODEL_STARTUP_TIMEOUT
        while not stop.is_set():
            if process.returncode is not None:
                raise RuntimeError(f"llama-server exited during startup ({process.returncode})")
            if await asyncio.to_thread(local_llm_ready, args.llama_port, args.llm_key):
                yield process
                return
            if time.monotonic() >= deadline:
                raise RuntimeError("llama-server did not load the model within 90 seconds")
            await asyncio.sleep(0.2)
        yield None
    finally:
        if process.returncode is None:
            try:
                process.terminate()
                await asyncio.wait_for(process.wait(), timeout=3)
            except ProcessLookupError:
                pass
            except TimeoutError:
                try:
                    process.kill()
                except ProcessLookupError:
                    pass
                await process.wait()


async def serve_voice_agent(args: argparse.Namespace, stop: asyncio.Event, model_process) -> None:
    srv = VoiceAgentServer(
        host=args.host,
        port=args.port,
        llm_url=args.llm_url,
        llm_model=args.llm_model,
        llm_key=args.llm_key,
        llm_timeout=120 if model_process else 25,
        enable_audio=not args.no_audio,
        models_dir=args.models_dir,
        piper_model=args.piper_model,
        stt_model=args.stt_model,
        cpu_threads=args.cpu_threads,
        vad_threshold=args.vad_threshold,
        noise_gate_db=args.noise_gate_db,
        end_pause_ms=args.end_pause_ms,
        barge_in_boost=args.barge_in_boost,
        allow_barge_in=not args.no_barge_in,
        allowed_origins=set(args.allowed_origin),
        inference_profile=getattr(args, "resolved_inference_profile", None),
        ctx_size=getattr(args, "resolved_ctx_size", None),
    )
    tasks = []
    try:
        bound_port = await srv.start_async()
        print(f"[LinguaPlay Voice Agent] Listening on http://{args.host}:{bound_port} (audio={not args.no_audio}, llm={args.llm_url})", flush=True)
        tasks.append(asyncio.create_task(stop.wait()))
        if model_process:
            tasks.append(asyncio.create_task(model_process.wait()))
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        if not stop.is_set():
            raise RuntimeError(f"llama-server stopped ({model_process.returncode})")
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await srv.stop_async()


async def _run_cli(args: argparse.Namespace) -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop.set)
        except NotImplementedError:
            pass
    async with managed_llm(args, stop) as model_process:
        if not stop.is_set():
            await serve_voice_agent(args, stop, model_process)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if args.inspect_device:
        specs = detect_device_specs(args.llama_server)
        selected = resolve_inference_plan(
            args.inference_profile,
            specs,
            ctx_size=args.ctx_size,
            threads=args.llama_threads,
            gpu_layers=args.gpu_layers,
            kv_quant=args.kv_quant,
            reasoning=args.reasoning,
        )
        profiles = {
            name: resolve_inference_plan(name, specs, reasoning=args.reasoning)
            for name in INFERENCE_PROFILES
        }
        print(json.dumps({"device": specs, "selected": selected, "profiles": profiles}, indent=2))
        return 0
    asyncio.run(_run_cli(args))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
