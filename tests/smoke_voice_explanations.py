"""Exercise live tutoring intent and spoken output against an OpenAI-compatible model.

Run with a local llama-server, for example:
  python3 tests/smoke_voice_explanations.py --llm-url http://127.0.0.1:18089/v1
"""
import argparse
import importlib.util
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('voice_explanation_service', ROOT / 'native/voice_agent_service.py')
svc = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = svc
spec.loader.exec_module(svc)

SHIKA = {
    'sentence': '冷蔵庫には卵が二つしか残っていない。',
    'sentenceEn': 'There are only two eggs left in the fridge.',
    'selectedPhrase': 'しか', 'activeWord': '卵', 'furigana': 'たまご', 'meaning': 'egg',
    'grammarMatches': [{'level': 'N4', 'pattern': '〜しか〜ない', 'meaning': 'only; nothing but'}],
}
CASES = [
    ('explain-japanese', SHIKA, 'Can you explain the Japanese in this line?',
     ('しか', r'negative|ない|beyond|exclud'), ()),
    ('explain-sentence', SHIKA, 'Can you explain this sentence?',
     ('しか', r'negative|ない|beyond|exclud'), ()),
    ('explain-contrast', {
        'sentence': '急いだのに、電車に間に合わなかった。',
        'sentenceEn': "Even though I hurried, I didn't catch the train.", 'selectedPhrase': 'のに',
    }, 'Can you explain this sentence?', ('のに', r'contrast|unexpected|against|expect'), ()),
    ('explain-state', {
        'sentence': '入口のドアが開いている。', 'sentenceEn': 'The entrance door is open.',
        'selectedPhrase': '開いている',
    }, 'Can you explain this sentence?', (r'開いている|ている', r'state|remains|result|currently open'), ()),
    ('explain-favor', {
        'sentence': '先生に作文を直してもらった。', 'sentenceEn': 'I had my teacher correct my essay.',
        'selectedPhrase': '直してもらった',
    }, 'Can you explain this sentence?', ('もらった', r'favor|receiv|benefit', 'teacher', 'speaker'), ()),
    ('explain-followup', SHIKA, 'I know the English. Please explain how the Japanese works.',
     ('しか', r'negative|ない|beyond|exclud'), ('Translate the whole sentence into English.',)),
    ('explain-shorthand', SHIKA, 'Can you explain it?', ('しか', r'negative|ない|beyond|exclud'), ()),
    ('breakdown', SHIKA, 'Please break it down word by word.', ('しか', r'negative|ない|beyond|exclud'), ()),
    ('translation', SHIKA, 'Translate the whole sentence into English.',
     (r'only|just', r'two|2', 'eggs', 'fridge|refrigerator'), ()),
    ('definition', SHIKA, 'What does the word 卵 mean?', ('egg',), ()),
    ('explain-word', SHIKA, 'Explain the word 卵.', ('egg',), ()),
]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--llm-url', required=True)
    parser.add_argument('--model', default='linguaplay-v6-debug')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    results = []
    for name, context, question, expected, history in CASES:
        session = svc.TutorSession(svc.OpenAICompatClient(args.llm_url, args.model, timeout=90))
        session.update_context(context)
        for previous in history:
            session.run_turn(previous)
        spoken = []
        response = session.run_turn(question, on_clause=spoken.append)
        audible = ' '.join(spoken)
        passed = all(re.search(pattern, audible, re.IGNORECASE) for pattern in expected)
        passed = bool(passed and not response.tool_calls)
        if name == 'translation':
            passed = passed and not svc._JAPANESE_SPEECH_RE.search(audible)
        if name in ('definition', 'explain-word'):
            passed = passed and len(audible.split()) <= 25
            passed = passed and not re.search(r'しか|負け|limit|negative', audible, re.IGNORECASE)
        results.append({'case': name, 'question': question, 'passed': bool(passed),
                        'reply': response.assistant, 'spoken': spoken})
        print(f"{'PASS' if passed else 'FAIL'} {name}: {audible}", flush=True)
    if args.output:
        args.output.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
    failed = sum(not result['passed'] for result in results)
    print(f'{len(results) - failed}/{len(results)} request and speech checks passed')
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main())
