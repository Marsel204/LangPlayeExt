"""Stdlib unit + real HTTP/WebSocket + native-host tests for LinguaPlay Live Voice Agent."""
from __future__ import annotations

import asyncio
import base64
import http.server
import importlib.util
import io
import json
import os
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import Mock, call

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('voice_agent_service', ROOT / 'native/voice_agent_service.py')
svc = importlib.util.module_from_spec(spec)
sys.modules['voice_agent_service'] = svc
spec.loader.exec_module(svc)

host_spec = importlib.util.spec_from_file_location('native_host', ROOT / 'native/native_host.py')
native_host = importlib.util.module_from_spec(host_spec)
host_spec.loader.exec_module(native_host)


def _client_ws_frame(text: str) -> bytes:
    payload = text.encode('utf-8')
    mask = b'\x12\x34\x56\x78'
    header = bytearray([0x81])
    n = len(payload)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.append(0x80 | 126)
        header.extend(struct.pack('!H', n))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack('!Q', n))
    header.extend(mask)
    masked = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
    return bytes(header) + masked


async def _client_ws_connect(host: str, port: int, origin: str):
    reader, writer = await asyncio.open_connection(host, port)
    key = base64.b64encode(b'linguaplay-test!').decode('latin1')
    req = (
        f'GET /ws HTTP/1.1\r\n'
        f'Host: {host}:{port}\r\n'
        f'Upgrade: websocket\r\n'
        f'Connection: Upgrade\r\n'
        f'Origin: {origin}\r\n'
        f'Sec-WebSocket-Key: {key}\r\n'
        f'Sec-WebSocket-Version: 13\r\n\r\n'
    ).encode('latin1')
    writer.write(req)
    await writer.drain()
    head = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), timeout=3.0)
    return head.decode('latin1'), reader, writer


class _MockLLMServer:
    """Minimal OpenAI-compatible SSE server for deterministic tests."""

    def __init__(self):
        self.received: list[dict] = []
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get('Content-Length', '0'))
                body = json.loads(self.rfile.read(length).decode('utf-8'))
                parent.received.append(body)
                last_user = body['messages'][-1]['content']
                if body.get('stream') is False:
                    reply = json.dumps({
                        'choices': [{'message': {'role': 'assistant', 'content': f'local:{last_user}'}, 'finish_reason': 'stop'}],
                    }).encode('utf-8')
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/json')
                    self.send_header('Content-Length', str(len(reply)))
                    self.end_headers()
                    self.wfile.write(reply)
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                if 'mark' in last_user.lower() and 'known' in last_user.lower():
                    chunks = [
                        {'choices': [{'delta': {'tool_calls': [{'index': 0, 'function': {'name': 'mark_word_status', 'arguments': '{"word": "諦める", '}}]}}]},
                        {'choices': [{'delta': {'tool_calls': [{'index': 0, 'function': {'arguments': '"status": "known"}'}}]}}]},
                    ]
                else:
                    chunks = [
                        {'choices': [{'delta': {'content': 'It adds regret, '}}]},
                        {'choices': [{'delta': {'content': 'showing they finished all the cake by accident.'}}]},
                    ]
                for ch in chunks:
                    self.wfile.write(f'data: {json.dumps(ch, ensure_ascii=False)}\n\n'.encode('utf-8'))
                    self.wfile.flush()
                self.wfile.write(b'data: [DONE]\n\n')
                self.wfile.flush()

        self.httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class VoiceAgentUnitTests(unittest.TestCase):
    def test_japanese_explanation_scope_preserves_definitions_and_player_help(self):
        for question in (
            'Can you explain the Japanese in this line?',
            'Can you explain this sentence?',
            'Explain why this grammar is used here.',
            'Can you explain it?',
            'Please break it down word by word.',
            'Walk me through this phrase.',
            'I know the English. Teach me how the Japanese works.',
        ):
            with self.subTest(question=question):
                self.assertTrue(svc.asks_for_japanese_breakdown(question))
        for question in (
            'Translate the whole sentence into English.',
            'What does the selected word mean?',
            'Explain the word 卵.',
            'Explain the Japanese word 卵.',
            'Explain how to save this word to Anki.',
            'Explain what back five seconds does.',
            'Save 卵 to Anki.',
            'How do you read 卵?',
        ):
            with self.subTest(question=question):
                self.assertFalse(svc.asks_for_japanese_breakdown(question))

    def test_explanations_use_repeatable_generation_and_keep_the_original_question(self):
        llm = Mock()
        llm.stream_chat.side_effect = lambda *args, **kwargs: iter(())
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '卵が二つしか残っていない。', 'activeWord': '卵'})
        explanation = 'Can you explain this sentence?'
        session.run_turn(explanation)
        self.assertEqual(llm.stream_chat.call_args.kwargs['temperature'], 0.0)
        messages = llm.stream_chat.call_args.args[0]
        self.assertIn(explanation, messages[-1]['content'])
        self.assertEqual(session.history[0]['content'], explanation)

        for question in (
            'Explain the word 卵.',
            'Explain how to save this word to Anki.',
            'Explain what back five seconds does.',
        ):
            with self.subTest(question=question):
                session.run_turn(question)
                self.assertEqual(llm.stream_chat.call_args.kwargs['temperature'], 0.3)
                self.assertTrue(llm.stream_chat.call_args.args[0][-1]['content'].endswith(question))

    def test_speech_routes_japanese_to_its_voice(self):
        audio = svc.LeanAudioEngine(
            models_dir=None, piper_model=None, stt_model='tiny.en', cpu_threads=1,
            vad_threshold=0.65, noise_gate_db=-44, end_pause_ms=1100, barge_in_boost=2,
            allow_barge_in=True, on_event=Mock(), on_utterance=Mock(),
            on_barge_in=Mock(), get_stt_prompt=Mock(), get_epoch=Mock(),
        )
        voices = Mock()
        audio._tts = voices.english
        audio._tts_ja = voices.japanese
        voices.english.synthesize.return_value = iter(())
        voices.japanese.synthesize.return_value = iter(())
        audio._speaking.set()

        audio.speak_clause('Say **猫がいる** in Japanese.')
        self.assertEqual(voices.mock_calls, [
            call.english.synthesize('Say'),
            call.japanese.synthesize('猫がいる'),
            call.english.synthesize('in Japanese.'),
        ])

        voices.reset_mock()
        audio._tts_ja = None
        audio.speak_clause('猫がいる。 It means there is a cat.')
        self.assertEqual(voices.mock_calls, [
            call.english.synthesize('It means there is a cat.'),
        ])

    def test_fast_path_commands_and_non_commands(self):
        ctx = {'activeWord': '懐かしい', 'playbackRate': 1.0}
        self.assertEqual(svc.match_fast_command('Pause the video please.', ctx)['name'], 'pause_video')
        self.assertEqual(svc.match_fast_command('resume', ctx)['name'], 'play_video')
        self.assertEqual(svc.match_fast_command('Replay that line!', ctx)['name'], 'replay_current_line')
        self.assertEqual(svc.match_fast_command('Jump back five seconds', ctx)['arguments'], {'seconds': -5})
        self.assertEqual(svc.match_fast_command('Could you please rewind by five seconds?', ctx)['arguments'], {'seconds': -5})
        self.assertEqual(svc.match_fast_command('Forward 10 seconds', ctx)['arguments'], {'seconds': 10})
        self.assertEqual(svc.match_fast_command('Slow down to 75 percent', ctx)['arguments'], {'rate': 0.75})
        self.assertEqual(svc.match_fast_command('normal speed', ctx)['arguments'], {'rate': 1.0})
        self.assertEqual(svc.match_fast_command('add to anki', ctx)['arguments'], {'word': '懐かしい'})
        self.assertIsNone(svc.match_fast_command('Why did they say 食べてしまった?', ctx))
        self.assertIsNone(svc.match_fast_command('add to anki', {}))

    def test_sentence_explanation_ignores_a_model_seek(self):
        llm = Mock()
        llm.stream_chat.return_value = iter([
            {'choices': [{'delta': {'tool_calls': [{
                'index': 0, 'function': {'name': 'seek_relative', 'arguments': '{"seconds": -5}'},
            }]}}]},
            {'choices': [{'delta': {'content': 'It means they ate it all.'}}]},
        ])
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '全部食べてしまった。'})
        on_tool_call = Mock(return_value={'ok': True})
        spoken = Mock()
        outcome = session.run_turn('Explain the whole sentence from five seconds ago.',
                                   on_clause=spoken, on_tool_call=on_tool_call)
        on_tool_call.assert_not_called()
        self.assertFalse(llm.stream_chat.call_args.kwargs.get('tools'))
        self.assertEqual(outcome.tool_calls, [])
        self.assertEqual(outcome.assistant, 'It means they ate it all.')
        spoken.assert_called_once_with(outcome.assistant)

    def test_vague_phrase_action_requires_a_word(self):
        llm = Mock()
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '池の氷が溶け始めている。', 'selectedPhrase': '溶け始めている'})
        callback = Mock(return_value={'ok': True})
        spoken = Mock()
        for text, prompt in [
            ('Save this to Anki, please.', 'Which word should I save?'),
            ('Could you mark the selected phrase as known?', 'Which word should I mark?'),
        ]:
            outcome = session.run_turn(text, on_clause=spoken, on_tool_call=callback)
            self.assertEqual(outcome.tool_calls, [])
            self.assertEqual(outcome.assistant, prompt)
        self.assertEqual(spoken.call_args_list, [call('Which word should I save?'), call('Which word should I mark?')])
        callback.assert_not_called()
        llm.stream_chat.assert_not_called()

        # An explicitly named word in the same subtitle is actionable.
        llm.stream_chat.return_value = iter([
            {'choices': [{'delta': {'tool_calls': [{
                'index': 0, 'function': {'name': 'save_anki_card', 'arguments': '{"word":"氷"}'},
            }]}}]},
        ])
        outcome = session.run_turn('Save 氷 to Anki.', on_tool_call=callback)
        self.assertEqual(outcome.tool_calls, [{'name': 'save_anki_card', 'arguments': {'word': '氷'}}])
        callback.assert_called_once_with('save_anki_card', {'word': '氷'})

    def test_vocab_model_cannot_substitute_a_word_or_status(self):
        llm = Mock()
        llm.stream_chat.return_value = iter([
            {'choices': [{'delta': {'tool_calls': [
                {'index': 0, 'function': {'name': 'mark_word_status', 'arguments': '{"word":"風","status":"known"}'}},
                {'index': 1, 'function': {'name': 'mark_word_status', 'arguments': '{"word":"氷","status":"learning"}'}},
            ]}}]},
        ])
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '氷が溶ける。', 'activeWord': '氷'})
        callback = Mock(return_value={'ok': True})
        outcome = session.run_turn('Mark this word as known.', on_tool_call=callback)
        self.assertEqual(outcome.tool_calls, [])
        callback.assert_not_called()

    def test_explanation_prompts_for_missing_subtitle_and_reports_empty_reply(self):
        llm = Mock()
        llm.stream_chat.return_value = iter(())
        session = svc.TutorSession(llm)
        spoken = Mock()
        request = 'Can you explain the whole sentence?'
        outcome = session.run_turn(request, on_clause=spoken)
        llm.stream_chat.assert_not_called()
        self.assertIn('subtitle', outcome.assistant)
        spoken.assert_called_once_with(outcome.assistant)

        session.update_context({'sentence': '全部食べてしまった。'})
        spoken.reset_mock()
        outcome = session.run_turn(request, on_clause=spoken)
        self.assertIn('try again', outcome.assistant.lower())
        spoken.assert_called_once_with(outcome.assistant)

    def test_tutor_speaks_japanese_once_and_keeps_romaji_in_chat(self):
        llm = Mock()
        llm.stream_chat.return_value = iter(
            {'choices': [{'delta': {'content': text}}]}
            for text in ('勉強します (benkyou ', 'shimasu) means to study. ',
                         'The romaji for this phrase is benkyou shimasu. ',
                         '勉強します。 ', 'Here, 学ぶ (to learn) is a related verb.')
        )
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '今日は勉強します。', 'selectedPhrase': '勉強します'})
        spoken = []
        response = session.run_turn('Explain this phrase.', on_clause=spoken.append)
        self.assertEqual(spoken, ['勉強します means to study.', 'Here, 学ぶ (to learn) is a related verb.'])
        self.assertIn('benkyou shimasu', response.assistant)

    def test_tutor_reads_the_selected_japanese_when_model_answers_in_romaji(self):
        llm = Mock()
        llm.stream_chat.return_value = iter([
            {'choices': [{'delta': {'content': 'The reading is tabete shimatta.'}}]},
        ])
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '全部食べてしまった。', 'selectedPhrase': '食べてしまった'})
        spoken = []
        response = session.run_turn('How do you read this?', on_clause=spoken.append)
        self.assertEqual(spoken, ['食べてしまった'])
        self.assertEqual(response.assistant, 'The reading is tabete shimatta.')

    def test_read_aloud_skips_quoted_and_unlabeled_romaji(self):
        llm = Mock()
        llm.stream_chat.return_value = iter(
            {'choices': [{'delta': {'content': text}}]}
            for text in ('Please read "kinou keeki o zenbu tabete shimatta." ',
                         'The phrase "tabete shimatta" means "ate it all". ',
                         'Kinou keeki o zenbu tabete shimatta. Kana reads tabete shimatta. ',
                         "Let's read this sentence now. 全部食べてしまった。 ",
                         'The phrase "食べてしまった" can express regret. ',
                         'Kara to o urome means "fill in the blanks". ',
                         'Here, 勉強 (benkyou) means study. Make more.')
        )
        session = svc.TutorSession(llm)
        session.update_context({'sentence': '昨日ケーキを全部食べてしまった。', 'selectedPhrase': '食べてしまった'})
        spoken = []
        session.run_turn('Read this phrase aloud and explain it.', on_clause=spoken.append)
        self.assertEqual(spoken, [
            '食べてしまった', 'The phrase means "ate it all".', 'The phrase can express regret.',
            'That phrase means "fill in the blanks".', 'Here, 勉強 means study.', 'Make more.',
        ])

    def test_strips_single_word_parenthetical_kana_and_inline_romaji_echoes(self):
        llm = Mock()
        llm.stream_chat.return_value = iter(
            {'choices': [{'delta': {'content': text}}]}
            for text in (
                '昨日 (きのう) means yesterday. ',
                '彼女 (kanojo) and ます (masu) and に (ni) and 乗り (noru) are common. ',
                'いいえ (no) and 家 (home) and 出す (to submit) keep English glosses. ',
                'ことは koto wa means the thing. ',
                'そんな is sonna meaning such. ',
                'Then say 本当に as honnito for emphasis. ',
                'Ni, に, marks the person. ',
                'Aete, 会えて, is the te-form. ',
                'No, 食べない means do not eat. ',
                'Romaji: furisou vs fururasai',
            )
        )
        session = svc.TutorSession(llm)
        session.update_context({
            'sentence': '昨日ケーキを全部食べてしまった。',
            'sentenceRomaji': 'kinou keeki o zenbu tabete shimatta',
        })
        spoken = []
        response = session.run_turn('Explain this sentence.', on_clause=spoken.append)
        self.assertEqual(spoken, [
            '昨日 means yesterday.',
            '彼女 and ます and に and 乗り are common.',
            'いいえ (no) and 家 (home) and 出す (to submit) keep English glosses.',
            'ことは means the thing.',
            'そんな, meaning such.',
            'Then say 本当に for emphasis.',
            'に marks the person.',
            '会えて is the te-form.',
            'No, 食べない means do not eat.',
        ])
        self.assertIn('Romaji: furisou vs fururasai', response.assistant)

    def test_converts_stray_inline_romaji_in_english_prose_to_hiragana_for_japanese_tts(self):
        llm = Mock()
        llm.stream_chat.return_value = iter(
            {'choices': [{'delta': {'content': text}}]}
            for text in (
                'Kinou means yesterday. ',
                'The verb shimau shows completion. ',
                'The suffix nakereba naranai adds obligation. ',
                'The word matte is the te-form of matu. ',
                'Sonna = such. ',
                'It changes to aete because the speaker is glad. ',
                'The word make is English and stays English.',
            )
        )
        session = svc.TutorSession(llm)
        session.update_context({
            'sentence': '彼女に会えてよかった。',
            'sentenceRomaji': 'kanojo ni aete yokatta',
        })
        spoken = []
        response = session.run_turn('Break down this grammar.', on_clause=spoken.append)
        self.assertEqual(spoken, [
            'きのう means yesterday.',
            'The verb しまう shows completion.',
            'The suffix なければ ならない adds obligation.',
            'The word まって is the te-form of まつ.',
            'そんな means such.',
            'It changes to あえて because the speaker is glad.',
            'The word make is English and stays English.',
        ])
        self.assertIn('Kinou means yesterday.', response.assistant)

    def test_keeps_distinct_contrasted_phrases_and_new_example_sentences(self):
        llm = Mock()
        llm.stream_chat.return_value = iter(
            {'choices': [{'delta': {'content': text}}]}
            for text in (
                '降りそう means it looks like rain. ',
                '降るらしい means people say it will rain. ',
                '降りそう shows your own guess. ',
                '降るらしい shows a rumor. ',
                'For example, せっかく旅行したのに雨だった。',
            )
        )
        session = svc.TutorSession(llm)
        session.update_context({
            'sentence': 'せっかく来たのに休みだった。',
            'selectedPhrase': 'せっかく',
        })
        spoken = []
        session.run_turn('Compare these.', on_clause=spoken.append)
        self.assertEqual(spoken, [
            '降りそう means it looks like rain.',
            '降るらしい means people say it will rain.',
            '降りそう shows your own guess.',
            '降るらしい shows a rumor.',
            'For example, せっかく旅行したのに雨だった。',
        ])

    def test_grounded_context_and_stt_prompt(self):
        ctx = svc.normalize_context({
            'sentence': '昨日ケーキを全部食べてしまった。',
            'sentenceRomaji': 'kinou keeki o zenbu tabete shimatta',
            'sentenceEn': 'I ended up eating all the cake yesterday.',
            'activeWord': '食べてしまった',
            'furigana': 'たべてしまった',
            'romaji': 'tabete shimatta',
            'meaning': 'ate completely (regret)',
            'grammarMatches': [{'level': 'N4', 'pattern': '〜てしまう', 'meaning': 'completion / regret'}],
        })
        grounded = svc.build_grounded_context(ctx)
        self.assertIn('食べてしまった', grounded)
        self.assertIn('たべてしまった', grounded)
        self.assertIn('N4 〜てしまう', grounded)
        self.assertNotIn('tabete shimatta', grounded)
        self.assertNotIn('kinou keeki', grounded)
        grounded_romaji = svc.build_grounded_context(ctx, include_romaji=True)
        self.assertIn('tabete shimatta', grounded_romaji)
        self.assertIn('kinou keeki', grounded_romaji)
        prompt = svc.build_stt_prompt(ctx)
        self.assertIn('tabete shimatta', prompt)
        self.assertLessEqual(len(prompt), 220)

    def test_origin_and_tool_validation(self):
        self.assertTrue(svc.is_allowed_origin(None))
        self.assertTrue(svc.is_allowed_origin('http://127.0.0.1:8787'))
        self.assertTrue(svc.is_allowed_origin('chrome-extension://abcdefghijklmnopabcdefghijklmnop'))
        self.assertFalse(svc.is_allowed_origin('https://evil.example'))
        self.assertFalse(svc.is_allowed_origin('chrome-extension://invalid-id'))

        self.assertEqual(svc.validate_tool_call('seek_relative', {'seconds': -120}), ('seek_relative', {'seconds': -60}))
        self.assertEqual(svc.validate_tool_call('set_playback_rate', {'rate': 75}), ('set_playback_rate', {'rate': 0.75}))
        self.assertIsNone(svc.validate_tool_call('run_shell', {'command': 'whoami'}))
        self.assertIsNone(svc.validate_tool_call('mark_word_status', {'word': '猫', 'status': 'unknown'}))


class VoiceAgentServerIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.mock_llm = _MockLLMServer()

    def tearDown(self):
        self.mock_llm.close()

    def test_http_health_origin_guard_and_ws_end_to_end(self):
        async def scenario():
            server = svc.VoiceAgentServer(
                host='127.0.0.1',
                port=0,
                llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
                llm_model='test-model',
                enable_audio=False,
            )
            port = await server.start_async()
            try:
                # 1. Health check works on loopback
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                def fetch_health(origin_hdr=None):
                    headers = {'Origin': origin_hdr} if origin_hdr else {}
                    req = urllib.request.Request(f'http://127.0.0.1:{port}/health', headers=headers)
                    with opener.open(req, timeout=2.0) as resp:
                        return json.loads(resp.read().decode('utf-8'))

                health = await asyncio.to_thread(fetch_health)
                self.assertTrue(health['ok'])
                self.assertEqual(health['service'], 'linguaplay-voice-agent')
                self.assertFalse(health['audio'])

                # 2. Untrusted web origin is rejected with 403
                with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                    await asyncio.to_thread(fetch_health, 'https://evil.example')
                self.assertEqual(ctx_err.exception.code, 403)

                # 3. Trusted extension WebSocket connects and exchanges context, fast-path, tutor Q&A, and LLM tool calls
                head, reader, writer = await _client_ws_connect('127.0.0.1', port, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')
                self.assertIn('101 Switching Protocols', head)
                try:
                    op, raw = await asyncio.wait_for(svc._ws_read_frame(reader), timeout=2.0)
                    self.assertEqual(op, 1)
                    hello = json.loads(raw.decode('utf-8'))
                    self.assertEqual(hello['type'], 'state')

                    # Send grounded context
                    writer.write(_client_ws_frame(json.dumps({
                        'type': 'context',
                        'context': {
                            'sentence': '昨日ケーキを全部食べてしまった。',
                            'sentenceRomaji': 'kinou keeki o zenbu tabete shimatta',
                            'activeWord': '諦める',
                            'furigana': 'あきらめる',
                            'romaji': 'akirameru',
                            'meaning': 'to give up',
                        },
                    })))
                    await writer.drain()

                    # A. Fast-path command (zero LLM requests)
                    writer.write(_client_ws_frame(json.dumps({'type': 'utterance', 'text': 'Jump back five seconds'})))
                    await writer.drain()
                    seen_tool = None
                    seen_turn = None
                    for _ in range(10):
                        _, frame_data = await asyncio.wait_for(svc._ws_read_frame(reader), timeout=3.0)
                        ev = json.loads(frame_data.decode('utf-8'))
                        if ev['type'] == 'tool_call':
                            seen_tool = ev
                            writer.write(_client_ws_frame(json.dumps({'type': 'tool_result', 'id': ev['id'], 'ok': True, 'spoken': 'Back 5 seconds.'})))
                            await writer.drain()
                        elif ev['type'] == 'turn':
                            seen_turn = ev
                            break
                    self.assertEqual(seen_tool['name'], 'seek_relative')
                    self.assertEqual(seen_tool['arguments'], {'seconds': -5})
                    self.assertEqual(len(self.mock_llm.received), 0)
                    self.assertIn('Back 5 seconds', seen_turn['assistant'])

                    # B. Grounded Japanese tutoring turn (hits mock LLM with grounded context)
                    writer.write(_client_ws_frame(json.dumps({'type': 'utterance', 'text': 'Why did they say 食べてしまった?'})))
                    await writer.drain()
                    tutor_turn = None
                    for _ in range(10):
                        _, frame_data = await asyncio.wait_for(svc._ws_read_frame(reader), timeout=3.0)
                        ev = json.loads(frame_data.decode('utf-8'))
                        if ev['type'] == 'turn':
                            tutor_turn = ev
                            break
                    self.assertEqual(len(self.mock_llm.received), 1)
                    sent_prompt = self.mock_llm.received[0]['messages'][-1]['content']
                    self.assertIn('昨日ケーキを全部食べてしまった。', sent_prompt)
                    self.assertIn('あきらめる', sent_prompt)
                    self.assertIn('regret', tutor_turn['assistant'])

                    # C. LLM-driven tool call turn
                    writer.write(_client_ws_frame(json.dumps({'type': 'utterance', 'text': 'Please mark 諦める as known'})))
                    await writer.drain()
                    llm_tool = None
                    llm_tool_turn = None
                    for _ in range(10):
                        _, frame_data = await asyncio.wait_for(svc._ws_read_frame(reader), timeout=3.0)
                        ev = json.loads(frame_data.decode('utf-8'))
                        if ev['type'] == 'tool_call':
                            llm_tool = ev
                            writer.write(_client_ws_frame(json.dumps({'type': 'tool_result', 'id': ev['id'], 'ok': True, 'spoken': 'Marked 諦める as known.'})))
                            await writer.drain()
                        elif ev['type'] == 'turn':
                            llm_tool_turn = ev
                            break
                    self.assertEqual(llm_tool['name'], 'mark_word_status')
                    self.assertEqual(llm_tool['arguments'], {'word': '諦める', 'status': 'known'})
                    self.assertIn('Marked 諦める as known', llm_tool_turn['assistant'])
                finally:
                    writer.close()
            finally:
                await server.stop_async()

        asyncio.run(scenario())

    def test_native_host_launches_and_reuses_voice_agent(self):
        ext_id = 'abcdefghijklmnopabcdefghijklmnop'
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                agent_port = sock.getsockname()[1]
            subprocess.run([
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--voice-agent', '--agent-no-audio',
                '--agent-port', str(agent_port),
                '--agent-llm-url', f'http://127.0.0.1:{self.mock_llm.port}/v1',
                '--extension-id', ext_id,
                '--install-dir', str(base / 'native'),
                '--state-dir', str(base / 'state'),
                '--user-data-dir', str(base / 'browser'),
            ], check=True, stdout=subprocess.DEVNULL)

            def call_host(msg):
                buf = io.BytesIO()
                native_host.write_message(buf, msg)
                res = subprocess.run(
                    [str(base / 'native/launch-server'), f'chrome-extension://{ext_id}/'],
                    input=buf.getvalue(), stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, check=True,
                )
                self.assertEqual(res.stderr, b'')
                return native_host.read_message(io.BytesIO(res.stdout))

            pid = None
            try:
                # Wrong port rejected
                bad = call_host({'action': 'ensure_voice_agent', 'port': agent_port + 1})
                self.assertFalse(bad['success'])

                first = call_host({'action': 'ensure_voice_agent', 'port': agent_port})
                self.assertTrue(first['success'], first)
                self.assertTrue(first['started'])
                pid = first['pid']

                second = call_host({'action': 'ensure_voice_agent', 'port': agent_port})
                self.assertTrue(second['success'])
                self.assertFalse(second['started'])
            finally:
                if pid:
                    try:
                        os.kill(pid, signal.SIGTERM)
                    except ProcessLookupError:
                        pass

    def test_failed_or_timed_out_tool_never_claims_success(self):
        sess = svc.TutorSession(svc.OpenAICompatClient(f'http://127.0.0.1:{self.mock_llm.port}/v1', 'm'))
        out_fail = sess.run_turn('pause', on_tool_call=lambda n, a: {'ok': False, 'spoken': 'Video unavailable.'})
        self.assertEqual(out_fail.assistant, 'Video unavailable.')
        out_timeout = sess.run_turn('pause', on_tool_call=lambda n, a: None)
        self.assertNotIn('Paused', out_timeout.assistant)
        out_llm_fail = sess.run_turn('Please mark 諦める as known', on_tool_call=lambda n, a: {'ok': False})
        self.assertNotIn('Marked', out_llm_fail.assistant)

    def test_native_host_starts_and_stops_managed_llama_server(self):
        ext_id = 'abcdefghijklmnopabcdefghijklmnop'
        with tempfile.TemporaryDirectory() as temp, socket.socket() as one, socket.socket() as two:
            base = Path(temp)
            one.bind(('127.0.0.1', 0))
            two.bind(('127.0.0.1', 0))
            agent_port, model_port = one.getsockname()[1], two.getsockname()[1]
            one.close()
            two.close()
            model = base / 'model.gguf'
            model.touch()
            mock_binary = base / 'llama-server'
            mock_binary.write_text(f'#!{sys.executable}\n' + '''
import http.server, json, os, sys
def flag(name):
    return sys.argv[sys.argv.index(name) + 1]
assert flag('--host') == '127.0.0.1'
assert '--jinja' in sys.argv and '--no-webui' in sys.argv
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/v1/models' or self.headers.get('Authorization') != 'Bearer ' + os.environ['LLAMA_API_KEY']:
            self.send_error(401)
            return
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps({'data': [{'id': flag('--alias')}]}).encode())
http.server.HTTPServer((flag('--host'), int(flag('--port'))), Handler).serve_forever()
''')
            mock_binary.chmod(0o700)
            installer = [
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--voice-agent', '--agent-no-audio', '--agent-port', str(agent_port),
                '--extension-id', ext_id, '--install-dir', str(base / 'native'),
                '--state-dir', str(base / 'state'), '--user-data-dir', str(base / 'browser'),
            ]
            subprocess.run([*installer, '--agent-local-model', str(model),
                            '--agent-llama-server', str(mock_binary), '--agent-llama-port', str(model_port)],
                           check=True, stdout=subprocess.DEVNULL)
            request = io.BytesIO()
            native_host.write_message(request, {'action': 'ensure_voice_agent', 'port': agent_port})
            result = subprocess.run([str(base / 'native/launch-server'), f'chrome-extension://{ext_id}/'],
                                    input=request.getvalue(), capture_output=True, timeout=15, check=True)
            started = native_host.read_message(io.BytesIO(result.stdout))
            self.assertTrue(started['success'], started)
            try:
                with urllib.request.urlopen(f'http://127.0.0.1:{agent_port}/health', timeout=2) as result:
                    health = json.load(result)
                self.assertEqual(health['llmModel'], svc.LOCAL_MODEL_ALIAS)
                self.assertEqual(health['llmUrl'], f'http://127.0.0.1:{model_port}/v1')
                self.assertEqual(health['inferenceProfile'], 'auto')
                self.assertIn(health['ctxSize'], (2048, 4096))
                with self.assertRaises(urllib.error.HTTPError) as denied:
                    urllib.request.urlopen(f'http://127.0.0.1:{model_port}/v1/models', timeout=2)
                self.assertEqual(denied.exception.code, 401)
                denied.exception.close()
            finally:
                os.kill(started['pid'], signal.SIGTERM)

            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                with socket.socket() as probe:
                    if probe.connect_ex(('127.0.0.1', model_port)) != 0:
                        break
                time.sleep(0.05)
            else:
                self.fail('The managed llama-server remained live after the agent exited')
            subprocess.run([*installer, '--agent-llm-url', f'http://127.0.0.1:{self.mock_llm.port}/v1'],
                           check=True, stdout=subprocess.DEVNULL)
            config = json.loads((base / 'native/config.json').read_text())
            self.assertIsNone(config['agent_local_llm'])

    def test_single_owner_routing_and_stale_epoch_cancellation(self):
        async def scenario():
            server = svc.VoiceAgentServer(
                host='127.0.0.1', port=0,
                llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
                llm_model='test-model', enable_audio=False,
            )
            port = await server.start_async()
            try:
                _, r1, w1 = await _client_ws_connect('127.0.0.1', port, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')
                _, r2, w2 = await _client_ws_connect('127.0.0.1', port, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')
                try:
                    await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)  # hello 1
                    await asyncio.wait_for(svc._ws_read_frame(r2), timeout=2.0)  # hello 2

                    # Tab 1 claims ownership and sets context
                    w1.write(_client_ws_frame(json.dumps({'type': 'cmd', 'cmd': 'start'})))
                    w1.write(_client_ws_frame(json.dumps({'type': 'context', 'context': {'sentence': '一'}})))
                    # Tab 2 tries to overwrite context without claiming ownership -> ignored
                    w2.write(_client_ws_frame(json.dumps({'type': 'context', 'context': {'sentence': '二'}})))
                    await w1.drain()
                    await w2.drain()
                    await asyncio.sleep(0.05)
                    self.assertEqual(server.session.context.get('sentence'), '一')

                    # Fast-path tool goes ONLY to owner (Tab 1), not Tab 2
                    w1.write(_client_ws_frame(json.dumps({'type': 'utterance', 'text': 'Jump back 5 seconds'})))
                    await w1.drain()
                    got_tool_1 = False
                    for _ in range(6):
                        _, raw = await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)
                        ev = json.loads(raw.decode('utf-8'))
                        if ev['type'] == 'tool_call':
                            got_tool_1 = True
                            w1.write(_client_ws_frame(json.dumps({'type': 'tool_result', 'id': ev['id'], 'ok': True, 'spoken': 'Back 5 seconds.'})))
                            await w1.drain()
                        elif ev['type'] == 'turn':
                            break
                    self.assertTrue(got_tool_1)
                    with self.assertRaises(asyncio.TimeoutError):
                        await asyncio.wait_for(svc._ws_read_frame(r2), timeout=0.15)

                    # Stale epoch utterance does not invoke LLM
                    before_llm = len(self.mock_llm.received)
                    stale_epoch = server._get_epoch()
                    server._bump_epoch()
                    server._run_utterance_worker('Why did they say 食べてしまった?', stale_epoch)
                    self.assertEqual(len(self.mock_llm.received), before_llm)

                    # Non-owner utterance must be ignored (S15)
                    before_non_owner = len(self.mock_llm.received)
                    w2.write(_client_ws_frame(json.dumps({'type': 'utterance', 'text': 'Why did they say 食べてしまった?'})))
                    await w2.drain()
                    await asyncio.sleep(0.1)
                    self.assertEqual(len(self.mock_llm.received), before_non_owner)

                    # Queued event from old owner/epoch must not leak to new owner (S14)
                    old_epoch = server._get_epoch()
                    w2.write(_client_ws_frame(json.dumps({'type': 'cmd', 'cmd': 'start'})))
                    await w2.drain()
                    await asyncio.wait_for(svc._ws_read_frame(r2), timeout=2.0)  # listening for w2
                    await server._send_to_owner_if_current({'type': 'turn', 'user': 'stale', 'assistant': 'stale'}, w1, old_epoch)
                    with self.assertRaises(asyncio.TimeoutError):
                        await asyncio.wait_for(svc._ws_read_frame(r2), timeout=0.15)

                    # Cancelled / owner-switched turn never dispatches next tool to new owner
                    cancel_ev = threading.Event()
                    res_switched = server._dispatch_tool_to_browser('seek_relative', {'seconds': -5}, w1, old_epoch, cancel_ev)
                    self.assertIsNone(res_switched)
                    with self.assertRaises(asyncio.TimeoutError):
                        await asyncio.wait_for(svc._ws_read_frame(r2), timeout=0.15)
                finally:
                    w1.close()
                    w2.close()
            finally:
                await server.stop_async()

        asyncio.run(scenario())

    def test_dead_audio_capture_and_write_failure_owner_release(self):
        events = []
        eng = svc.LeanAudioEngine(
            models_dir=None, piper_model=None, stt_model='tiny.en', cpu_threads=2,
            vad_threshold=0.65, noise_gate_db=-44.0, end_pause_ms=1100, barge_in_boost=2.0,
            allow_barge_in=True, on_event=events.append, on_utterance=lambda t, ep: None,
            on_barge_in=lambda: None, get_stt_prompt=lambda: '', get_epoch=lambda: 0,
        )
        eng._capture_error = 'pw-record exited'
        eng._capture_failed.set()
        self.assertFalse(eng.is_audio_available)
        eng.set_listening(True)
        self.assertTrue(eng.paused.is_set())
        self.assertEqual(events[-1]['state'], 'error')
        self.assertIn('pw-record exited', events[-1]['detail'])

        async def check_write_release():
            server = svc.VoiceAgentServer(
                host='127.0.0.1', port=0,
                llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
                llm_model='test-model', enable_audio=False,
            )
            class BrokenWriter:
                def write(self, data): raise ConnectionResetError('broken pipe')
                async def drain(self): pass
            bw = BrokenWriter()
            server._owner = bw
            server._clients.add(bw)
            epoch_before = server._get_epoch()
            sent = await server._send_to_writer(bw, {'type': 'state', 'state': 'listening'})
            self.assertFalse(sent)
            self.assertIsNone(server._owner)
            self.assertGreater(server._get_epoch(), epoch_before)

        asyncio.run(check_write_release())

        # S18: reset_history during a turn prevents stale history append
        sess = svc.TutorSession(svc.OpenAICompatClient(f'http://127.0.0.1:{self.mock_llm.port}/v1', 'm'))
        _, _, gen = sess._snapshot()
        sess.reset_history()
        sess._append_turn('old question', 'old answer', gen)
        self.assertEqual(sess.history, [])

        # S16: same-session barge-in wakes pending tool wait immediately
        srv2 = svc.VoiceAgentServer(
            host='127.0.0.1', port=0,
            llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
            llm_model='test-model', enable_audio=False,
        )
        ev = threading.Event()
        srv2._pending_tools['t1'] = (ev, {}, None)
        srv2._interrupt_turn(invalidate_session=False)
        self.assertTrue(ev.is_set())

    def test_server_reinstall_preserves_voice_agent_config(self):
        ext_id = 'abcdefghijklmnopabcdefghijklmnop'
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            srv_py = base / 'Server.py'
            srv_py.write_text('# stub\n')
            subprocess.run([
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--voice-agent', '--agent-no-audio', '--agent-port', '8899',
                '--agent-llm-url', 'http://127.0.0.1:8080/v1',
                '--extension-id', ext_id,
                '--install-dir', str(base / 'native'),
                '--state-dir', str(base / 'state'),
                '--user-data-dir', str(base / 'browser'),
            ], check=True, stdout=subprocess.DEVNULL)
            subprocess.run([
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--server', str(srv_py),
                '--extension-id', ext_id,
                '--install-dir', str(base / 'native'),
                '--state-dir', str(base / 'state'),
                '--user-data-dir', str(base / 'browser'),
            ], check=True, stdout=subprocess.DEVNULL)
            cfg = json.loads((base / 'native/config.json').read_text())
            self.assertEqual(cfg['server_path'], str(srv_py.resolve()))
            self.assertEqual(cfg['agent_port'], 8899)
            self.assertEqual(cfg['agent_llm_url'], 'http://127.0.0.1:8080/v1')
            self.assertTrue(cfg['agent_no_audio'])

    def test_local_chat_completions_relay_and_origin_guard(self):
        async def scenario():
            server = svc.VoiceAgentServer(
                host='127.0.0.1', port=0,
                llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
                llm_model=svc.LOCAL_MODEL_ALIAS,
                enable_audio=False,
            )
            port = await server.start_async()
            try:
                def http_call(method, path, payload=None, origin=None):
                    headers = {'Content-Type': 'application/json'} if payload is not None else {}
                    if origin:
                        headers['Origin'] = origin
                    req = urllib.request.Request(
                        f'http://127.0.0.1:{port}{path}',
                        data=json.dumps(payload).encode('utf-8') if payload is not None else None,
                        headers=headers,
                        method=method,
                    )
                    with urllib.request.urlopen(req, timeout=3) as resp:
                        return resp.status, json.loads(resp.read().decode('utf-8'))

                status, health = await asyncio.to_thread(http_call, 'GET', '/health')
                self.assertEqual(status, 200)
                self.assertTrue(health.get('localChat'))

                status, models = await asyncio.to_thread(http_call, 'GET', '/v1/models')
                self.assertEqual(status, 200)
                self.assertEqual(models['data'][0]['id'], svc.LOCAL_MODEL_ALIAS)

                status, reply = await asyncio.to_thread(
                    http_call,
                    'POST',
                    '/v1/chat/completions',
                    {'messages': [{'role': 'user', 'content': 'ping'}], 'response_format': {'type': 'json_object'}},
                    'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
                )
                self.assertEqual(status, 200)
                self.assertEqual(reply['choices'][0]['message']['content'], 'local:ping')
                self.assertEqual(self.mock_llm.received[-1]['model'], svc.LOCAL_MODEL_ALIAS)
                self.assertEqual(self.mock_llm.received[-1]['response_format'], {'type': 'json_object'})

                with self.assertRaises(urllib.error.HTTPError) as denied:
                    await asyncio.to_thread(
                        http_call,
                        'POST',
                        '/v1/chat/completions',
                        {'messages': [{'role': 'user', 'content': 'ping'}]},
                        'https://evil.example',
                    )
                self.assertEqual(denied.exception.code, 403)
                denied.exception.close()
            finally:
                await server.stop_async()

        asyncio.run(scenario())

    def test_standby_and_commit_and_pause_ws_commands(self):
        async def scenario():
            server = svc.VoiceAgentServer(
                host='127.0.0.1', port=0,
                llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
                llm_model='test-model', enable_audio=False,
            )
            port = await server.start_async()
            try:
                _, r1, w1 = await _client_ws_connect('127.0.0.1', port, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')
                try:
                    await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)  # hello
                    w1.write(_client_ws_frame(json.dumps({'type': 'cmd', 'cmd': 'standby'})))
                    await w1.drain()
                    _, raw = await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)
                    msg = json.loads(raw.decode('utf-8'))
                    self.assertEqual(msg['state'], 'paused')
                    self.assertEqual(msg['detail'], 'Standby')

                    w1.write(_client_ws_frame(json.dumps({'type': 'cmd', 'cmd': 'start'})))
                    await w1.drain()
                    _, raw = await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)
                    msg = json.loads(raw.decode('utf-8'))
                    self.assertEqual(msg['state'], 'listening')

                    w1.write(_client_ws_frame(json.dumps({'type': 'cmd', 'cmd': 'commit_and_pause'})))
                    await w1.drain()
                    _, raw = await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)
                    msg = json.loads(raw.decode('utf-8'))
                    self.assertEqual(msg['state'], 'paused')
                    self.assertEqual(msg['detail'], 'Standby')
                finally:
                    w1.close()
            finally:
                await server.stop_async()

        asyncio.run(scenario())

    def test_commit_and_pause_transcribes_and_runs_turn_while_mic_stays_paused(self):
        class _FakeArray:
            def __init__(self, values):
                self.values = list(values)
            def copy(self):
                return _FakeArray(self.values)
            def astype(self, _dtype):
                return _FakeArray([float(v) for v in self.values])
            def __truediv__(self, denom):
                return _FakeArray([v / denom for v in self.values])
            def __mul__(self, other):
                return _FakeArray([a * b for a, b in zip(self.values, other.values)])
            def __len__(self):
                return len(self.values)

        class _FakeNP:
            int16 = int
            float32 = float
            @staticmethod
            def frombuffer(raw, dtype=int):
                return _FakeArray(struct.unpack(f'<{len(raw) // 2}h', raw))
            @staticmethod
            def concatenate(arrays):
                merged = []
                for a in arrays:
                    merged.extend(a.values)
                return _FakeArray(merged)
            @staticmethod
            def mean(arr):
                return sum(arr.values) / max(1, len(arr.values))
            @staticmethod
            def sqrt(val):
                return val ** 0.5
            @staticmethod
            def log10(val):
                import math
                return math.log10(val)

        class _FakeSeg:
            def __init__(self, text):
                self.text = text

        class _FakeSTT:
            def __init__(self):
                self.calls = 0
            def transcribe(self, arr, **_kwargs):
                self.calls += 1
                return [_FakeSeg('What does 食べる mean?')], None

        class _FakeVAD:
            def step(self, _f32):
                return 0.95
            def reset(self):
                pass

        async def scenario():
            server = svc.VoiceAgentServer(
                host='127.0.0.1', port=0,
                llm_url=f'http://127.0.0.1:{self.mock_llm.port}/v1',
                llm_model='test-model', enable_audio=False,
            )
            fake_stt = _FakeSTT()
            audio = svc.LeanAudioEngine(
                models_dir=None, piper_model=None, stt_model='tiny.en', cpu_threads=1,
                vad_threshold=0.5, noise_gate_db=-60.0, end_pause_ms=1100,
                barge_in_boost=2.0, allow_barge_in=True,
                on_event=server._emit_owner_threadsafe,
                on_utterance=server._handle_utterance_async,
                on_barge_in=lambda: server._interrupt_turn(invalidate_session=False),
                get_stt_prompt=lambda: '',
                get_epoch=server._get_epoch,
            )
            audio._np = _FakeNP
            audio._stt = fake_stt
            audio._vad = _FakeVAD()
            audio.speak_clause = lambda *_a, **_kw: None
            audio.finish_speaking = lambda *_a, **_kw: None
            audio.stop_speaking = lambda: None
            audio._capture_ready.set()
            audio.running.set()

            # Feed 10 loud frames (triggers in_speech at frame 6) then trigger commit_and_pause on frame 10, then stay open like a real mic stream
            loud_frame = struct.pack('<512h', *([12000] * 512))
            read_count = 0
            stop_capture = threading.Event()
            class _FakeStdout:
                def read(self, n):
                    nonlocal read_count
                    read_count += 1
                    if read_count == 10:
                        audio.commit_and_pause()
                    if read_count <= 11:
                        return loud_frame
                    stop_capture.wait(timeout=5.0)
                    return b''
            class _FakeProc:
                stdout = _FakeStdout()

            port = await server.start_async()
            server._audio = audio
            try:
                _, r1, w1 = await _client_ws_connect('127.0.0.1', port, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')
                try:
                    await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)  # hello
                    w1.write(_client_ws_frame(json.dumps({'type': 'cmd', 'cmd': 'start'})))
                    await w1.drain()
                    # Wait for server to claim ownership and enter listening before feeding audio
                    _, raw = await asyncio.wait_for(svc._ws_read_frame(r1), timeout=2.0)
                    self.assertEqual(json.loads(raw.decode('utf-8'))['state'], 'listening')

                    with unittest.mock.patch.object(svc.subprocess, 'Popen', return_value=_FakeProc()):
                        stt_t = threading.Thread(target=audio._stt_loop, daemon=True)
                        cap_t = threading.Thread(target=audio._capture_loop, daemon=True)
                        stt_t.start()
                        cap_t.start()

                        # Read messages until turn completes and returns to paused/Standby while capture stays paused
                        seen_turn = None
                        seen_standby_after_turn = False
                        deadline = time.monotonic() + 4.0
                        while time.monotonic() < deadline:
                            try:
                                _, raw = await asyncio.wait_for(svc._ws_read_frame(r1), timeout=0.5)
                            except asyncio.TimeoutError:
                                break
                            msg = json.loads(raw.decode('utf-8'))
                            if msg.get('type') == 'turn':
                                seen_turn = msg
                            elif seen_turn and msg.get('type') == 'state' and msg.get('state') == 'paused' and msg.get('detail') == 'Standby':
                                seen_standby_after_turn = True
                                break

                        audio.running.clear()
                        stop_capture.set()
                        audio._utterance_q.put(None)
                        cap_t.join(timeout=3.0)
                        stt_t.join(timeout=3.0)

                    self.assertTrue(audio.paused.is_set(), 'Mic capture must remain paused after PTT release')
                    self.assertEqual(fake_stt.calls, 1, 'Committed PTT speech must be transcribed once while paused')
                    self.assertIsNotNone(seen_turn, 'Committed PTT speech must produce an assistant turn while paused')
                    self.assertEqual(seen_turn['user'], 'What does 食べる mean?')
                    self.assertTrue(seen_standby_after_turn, 'Agent must return to paused/Standby after answering')

                    # Hard pause must still block uncommitted/cancelled audio
                    audio.set_listening(False)
                    self.assertFalse(audio.is_commit_active(1))
                finally:
                    stop_capture.set()
                    w1.close()
            finally:
                audio.running.clear()
                server._audio = None
                await server.stop_async()

        asyncio.run(scenario())

    def test_resume_during_committed_transcription_drops_stale_commit(self):
        class _FakeArray:
            def __init__(self, values):
                self.values = list(values)
            def astype(self, _dtype):
                return self
            def __truediv__(self, _denom):
                return self

        class _FakeNP:
            float32 = float

        class _FakeSeg:
            def __init__(self, text):
                self.text = text

        events = []
        utterances = []

        class _ResumeMidTranscribeSTT:
            def __init__(self, audio_ref, result_text):
                self.audio_ref = audio_ref
                self.result_text = result_text
            def transcribe(self, _arr, **_kwargs):
                # User presses trigger key again while previous committed PTT audio is transcribing
                self.audio_ref.set_listening(True)
                return ([_FakeSeg(self.result_text)] if self.result_text else []), None

        for transcript in ('', 'What does 食べる mean?'):
            events.clear()
            utterances.clear()
            audio = svc.LeanAudioEngine(
                models_dir=None, piper_model=None, stt_model='tiny.en', cpu_threads=1,
                vad_threshold=0.5, noise_gate_db=-60.0, end_pause_ms=1100,
                barge_in_boost=2.0, allow_barge_in=True,
                on_event=lambda ev, **_kw: events.append(ev),
                on_utterance=lambda text, epoch, cid=0: utterances.append((text, epoch, cid)),
                on_barge_in=lambda: None,
                get_stt_prompt=lambda: '',
                get_epoch=lambda: 1,
            )
            audio._np = _FakeNP
            audio._capture_ready.set()
            audio.running.set()
            audio._stt = _ResumeMidTranscribeSTT(audio, transcript)
            audio.commit_and_pause()
            commit_id = audio._active_commit
            audio._utterance_q.put((1, _FakeArray([1000.0] * 16), commit_id))
            audio._utterance_q.put(None)
            audio._stt_loop()

            self.assertFalse(audio.paused.is_set(), 'Mic must remain actively listening after resume')
            self.assertEqual(utterances, [], 'Invalidated commit_id must not dispatch a stale utterance')
            self.assertFalse(
                any(ev.get('state') == 'paused' for ev in events),
                f'Invalidated commit_id must not emit paused/Standby after resume: {events}',
            )

    def test_sounddevice_backend_captures_speaks_and_aborts_without_pipewire(self):
        import types
        class _FakeArray:
            def __init__(self, values):
                self.values = list(values)
            def copy(self):
                return _FakeArray(self.values)
            def astype(self, _dtype):
                return _FakeArray([float(v) for v in self.values])
            def __truediv__(self, denom):
                return _FakeArray([v / denom for v in self.values])
            def __mul__(self, other):
                return _FakeArray([a * b for a, b in zip(self.values, other.values)])
            def __len__(self):
                return len(self.values)
            def tobytes(self):
                return struct.pack(f'<{len(self.values)}h', *[int(v) for v in self.values])

        class _FakeNP:
            int16 = int
            float32 = float
            @staticmethod
            def frombuffer(raw, dtype=int):
                return _FakeArray(struct.unpack(f'<{len(raw) // 2}h', raw))
            @staticmethod
            def asarray(values, dtype=int):
                return values if isinstance(values, _FakeArray) else _FakeArray(values)
            @staticmethod
            def concatenate(arrays):
                merged = []
                for a in arrays:
                    merged.extend(a.values)
                return _FakeArray(merged)
            @staticmethod
            def mean(arr):
                return sum(arr.values) / max(1, len(arr.values))
            @staticmethod
            def sqrt(val):
                return val ** 0.5
            @staticmethod
            def log10(val):
                import math
                return math.log10(val)

        loud_frame = struct.pack('<512h', *([12000] * 512))
        stop_capture = threading.Event()
        read_count = 0
        out_chunks = []
        out_state = {'started': 0, 'stopped': 0, 'aborted': 0, 'closed': 0}

        class _FakeRawInputStream:
            def __init__(self, **kwargs):
                self.kwargs = kwargs
                self.closed = False
            def start(self):
                pass
            def read(self, frames):
                nonlocal read_count
                read_count += 1
                if read_count == 10:
                    audio.commit_and_pause()
                if read_count <= 11:
                    return loud_frame, False
                stop_capture.wait(timeout=3.0)
                raise RuntimeError('stream closed')
            def abort(self):
                stop_capture.set()
            def close(self):
                self.closed = True

        class _FakeRawOutputStream:
            def __init__(self, **kwargs):
                self.kwargs = kwargs
            def start(self):
                out_state['started'] += 1
            def write(self, data):
                out_chunks.append(bytes(data))
            def stop(self):
                out_state['stopped'] += 1
            def abort(self):
                out_state['aborted'] += 1
            def close(self):
                out_state['closed'] += 1

        fake_sd = types.SimpleNamespace(
            RawInputStream=_FakeRawInputStream,
            RawOutputStream=_FakeRawOutputStream,
        )

        class _FakeVAD:
            def step(self, _f32):
                return 0.95
            def reset(self):
                pass

        class _FakeChunk:
            sample_rate = 22050
            audio_int16_array = _FakeArray([1000] * 3000)

        class _FakeVoice:
            def synthesize(self, _text):
                yield _FakeChunk()

        events = []
        audio = svc.LeanAudioEngine(
            models_dir=None, piper_model=None, stt_model='tiny.en', cpu_threads=1,
            vad_threshold=0.5, noise_gate_db=-60.0, end_pause_ms=1100,
            barge_in_boost=2.0, allow_barge_in=True,
            on_event=lambda ev, **_kw: events.append(ev),
            on_utterance=lambda *_a: None,
            on_barge_in=lambda: None,
            get_stt_prompt=lambda: '',
            get_epoch=lambda: 1,
        )
        audio._audio_backend = 'sounddevice'
        audio._sd = fake_sd
        audio._np = _FakeNP
        audio._vad = _FakeVAD()
        audio._tts = _FakeVoice()
        audio._tts_sr = 22050
        audio.running.set()
        audio.paused.clear()

        # Verify sounddevice capture + commit_and_pause works without spawning PipeWire subprocesses
        with unittest.mock.patch.object(svc.subprocess, 'Popen', side_effect=AssertionError('PipeWire must not run on sounddevice backend')):
            cap_t = threading.Thread(target=audio._capture_loop, daemon=True)
            cap_t.start()
            epoch, pcm, commit_id = audio._utterance_q.get(timeout=3.0)
            audio.shutdown()
            cap_t.join(timeout=3.0)

            self.assertEqual(epoch, 1)
            self.assertGreater(len(pcm), 512)
            self.assertGreater(commit_id, 0)

            # Verify TTS playback writes chunked int16 PCM to RawOutputStream and stops cleanly
            audio.speak_clause('Hello world')
            audio.finish_speaking()
            self.assertEqual(out_state['started'], 1)
            self.assertEqual(out_state['stopped'], 1)
            self.assertEqual(out_state['closed'], 1)
            self.assertEqual(sum(len(c) for c in out_chunks), 3000 * 2)
            self.assertGreaterEqual(len(out_chunks), 2, 'Large audio should be written in chunks for responsive barge-in')

            # Verify stop_speaking aborts active playback stream immediately
            audio.begin_speaking()
            audio.stop_speaking()
            self.assertEqual(out_state['aborted'], 1)
            self.assertFalse(audio._speaking.is_set())


class DeviceInferenceProfileTests(unittest.TestCase):
    def test_resolve_inference_plan_adapts_to_device_specs(self):
        laptop_cpu = {'physicalCores': 4, 'logicalCpus': 8, 'ramTotalGb': 7.45, 'gpuBackend': None}
        auto_laptop = svc.resolve_inference_plan('auto', laptop_cpu)
        self.assertEqual(auto_laptop['ctxSize'], 2048)
        self.assertEqual(auto_laptop['threads'], 4)
        self.assertEqual(auto_laptop['threadsBatch'], 4)
        self.assertEqual(auto_laptop['flashAttn'], 'on')
        self.assertEqual(auto_laptop['kvQuant'], 'f16')
        self.assertIsNone(auto_laptop['gpuLayers'])
        self.assertEqual(auto_laptop['reasoning'], 'off')

        tiny_ram = {'physicalCores': 2, 'logicalCpus': 4, 'ramTotalGb': 4.0, 'gpuBackend': None}
        self.assertEqual(svc.resolve_inference_plan('auto', tiny_ram)['kvQuant'], 'q8_0')

        gpu_box = {'physicalCores': 8, 'logicalCpus': 16, 'ramTotalGb': 16.0, 'gpuBackend': 'vulkan'}
        auto_gpu = svc.resolve_inference_plan('auto', gpu_box)
        self.assertEqual(auto_gpu['ctxSize'], 4096)
        self.assertEqual(auto_gpu['gpuLayers'], 99)
        self.assertEqual(auto_gpu['kvQuant'], 'f16')

        cpu_forced = svc.resolve_inference_plan('cpu-fast', gpu_box)
        self.assertEqual(cpu_forced['gpuLayers'], 0)
        self.assertEqual(cpu_forced['ctxSize'], 2048)

        low_ram = svc.resolve_inference_plan('low-ram', laptop_cpu, ctx_size=1024, threads=2)
        self.assertEqual(low_ram['ctxSize'], 1024)
        self.assertEqual(low_ram['threads'], 2)
        self.assertEqual(low_ram['kvQuant'], 'q8_0')

    def test_build_llama_server_command_and_inspect_device_cli(self):
        llama = Path('/tmp/llama-server')
        model = Path('/tmp/model.gguf')
        cpu_plan = svc.resolve_inference_plan(
            'auto',
            {'physicalCores': 4, 'logicalCpus': 8, 'ramTotalGb': 7.45, 'gpuBackend': None},
        )
        cmd_cpu = svc.build_llama_server_command(llama, model, 8081, cpu_plan)
        self.assertIn('--threads', cmd_cpu)
        self.assertEqual(cmd_cpu[cmd_cpu.index('--threads') + 1], '4')
        self.assertEqual(cmd_cpu[cmd_cpu.index('--ctx-size') + 1], '2048')
        self.assertEqual(cmd_cpu[cmd_cpu.index('--flash-attn') + 1], 'on')
        self.assertEqual(cmd_cpu[cmd_cpu.index('--reasoning') + 1], 'off')
        self.assertNotIn('--cache-type-k', cmd_cpu)
        self.assertNotIn('--n-gpu-layers', cmd_cpu)

        low_plan = svc.resolve_inference_plan(
            'low-ram',
            {'physicalCores': 4, 'logicalCpus': 8, 'ramTotalGb': 7.45, 'gpuBackend': 'vulkan'},
        )
        cmd_low = svc.build_llama_server_command(llama, model, 8081, low_plan)
        self.assertEqual(cmd_low[cmd_low.index('--cache-type-k') + 1], 'q8_0')
        self.assertEqual(cmd_low[cmd_low.index('--cache-type-v') + 1], 'q8_0')
        self.assertEqual(cmd_low[cmd_low.index('--n-gpu-layers') + 1], '0')

        inspect = subprocess.run(
            [sys.executable, str(ROOT / 'native/voice_agent_service.py'), '--inspect-device'],
            capture_output=True, text=True, check=True, timeout=10,
        )
        payload = json.loads(inspect.stdout)
        self.assertIn('device', payload)
        self.assertEqual(payload['selected']['profile'], 'auto')
        self.assertEqual(set(payload['profiles']), set(svc.INFERENCE_PROFILES))

    def test_install_host_forwards_inference_profile_options(self):
        ext_id = 'abcdefghijklmnopabcdefghijklmnop'
        with tempfile.TemporaryDirectory() as temp, socket.socket() as one, socket.socket() as two:
            base = Path(temp)
            one.bind(('127.0.0.1', 0))
            two.bind(('127.0.0.1', 0))
            agent_port, model_port = one.getsockname()[1], two.getsockname()[1]
            one.close()
            two.close()
            model = base / 'model.gguf'
            model.touch()
            marker = base / 'llama-args.json'
            mock_binary = base / 'llama-server'
            mock_binary.write_text(
                f'#!{sys.executable}\n'
                f'import json, sys; from pathlib import Path\n'
                f'Path({str(marker)!r}).write_text(json.dumps(sys.argv[1:]))\n'
                f'raise SystemExit(7)\n'
            )
            mock_binary.chmod(0o700)
            subprocess.run([
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--voice-agent', '--agent-no-audio', '--agent-port', str(agent_port),
                '--extension-id', ext_id, '--install-dir', str(base / 'native'),
                '--state-dir', str(base / 'state'), '--user-data-dir', str(base / 'browser'),
                '--agent-local-model', str(model), '--agent-llama-server', str(mock_binary),
                '--agent-llama-port', str(model_port),
                '--agent-inference-profile', 'low-ram', '--agent-ctx-size', '1536',
                '--agent-llama-threads', '2',
            ], check=True, stdout=subprocess.DEVNULL)
            req = io.BytesIO()
            native_host.write_message(req, {'action': 'ensure_voice_agent', 'port': agent_port})
            res = subprocess.run([str(base / 'native/launch-server'), f'chrome-extension://{ext_id}/'],
                                 input=req.getvalue(), capture_output=True, timeout=15, check=True)
            started = native_host.read_message(io.BytesIO(res.stdout))
            self.assertFalse(started['success'])
            llama_args = json.loads(marker.read_text())
            self.assertEqual(llama_args[llama_args.index('--ctx-size') + 1], '1536')
            self.assertEqual(llama_args[llama_args.index('--threads') + 1], '2')
            self.assertEqual(llama_args[llama_args.index('--cache-type-k') + 1], 'q8_0')
            self.assertEqual(llama_args[llama_args.index('--reasoning') + 1], 'off')

            # Re-running with --voice-agent --agent-inference-profile updates the existing local model config
            subprocess.run([
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--voice-agent', '--extension-id', ext_id,
                '--install-dir', str(base / 'native'), '--state-dir', str(base / 'state'),
                '--user-data-dir', str(base / 'browser'),
                '--agent-inference-profile', 'cpu-fast', '--agent-ctx-size', '2048',
            ], check=True, stdout=subprocess.DEVNULL)
            updated_cfg = json.loads((base / 'native/config.json').read_text())
            self.assertEqual(updated_cfg['agent_local_llm']['inference_profile'], 'cpu-fast')
            self.assertEqual(updated_cfg['agent_local_llm']['ctx_size'], 2048)

            # Re-running with --agent-local-model clears stale ctx/thread/kv overrides
            subprocess.run([
                sys.executable, str(ROOT / 'native/install_host.py'),
                '--voice-agent', '--extension-id', ext_id,
                '--install-dir', str(base / 'native'), '--state-dir', str(base / 'state'),
                '--user-data-dir', str(base / 'browser'),
                '--agent-local-model', str(model), '--agent-llama-server', str(mock_binary),
                '--agent-llama-port', str(model_port), '--agent-inference-profile', 'auto',
            ], check=True, stdout=subprocess.DEVNULL)
            reset_cfg = json.loads((base / 'native/config.json').read_text())
            self.assertEqual(reset_cfg['agent_local_llm']['inference_profile'], 'auto')
            self.assertNotIn('ctx_size', reset_cfg['agent_local_llm'])


if __name__ == '__main__':
    unittest.main()
