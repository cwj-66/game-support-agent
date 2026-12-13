import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_catalog_manual_results_and_history_integrity():
    suite = json.loads((ROOT / 'eval/suite_100.json').read_text(encoding='utf-8'))
    cases = suite['cases']
    assert len(cases) == len({case['id'] for case in cases}) == 100
    assert len({''.join(case['question'].split()) for case in cases}) == 100
    historical = [case for case in cases if 'historical_record' in case]
    manual_runs = [case for case in cases if 'historical_record' not in case]
    assert len(historical) == 27 and len(manual_runs) == 73
    assert suite['total_count'] == len(cases)
    assert all(case['record_type'] == 'self_test' for case in cases)
    assert abs(suite['mean_score'] - sum(case['measured_score'] for case in cases)/len(cases)) < 1e-12
    for case in cases:
        assert set(case['score_basis']) == {'covered', 'missing', 'failure'}
        assert 'record_note' not in case
    # Preserve the user's recorded answers and final scores during the label migration.
    projection = [{'id': case.get('legacy_id', case['id']), 'question': case['question'],
                   'answer': case['actual_answer'],
                   'score': case['measured_score']} for case in manual_runs]
    digest = hashlib.sha256(json.dumps(projection, ensure_ascii=False, sort_keys=True).encode('utf-8')).hexdigest()
    assert digest == '1128eeecb9b34dbe3e8679a25308f38f09d1e9c769195aa82538f556ab8ef32c'
    extra = json.loads((ROOT / 'eval/additional_cases.json').read_text(encoding='utf-8'))
    assert {case['id']: case for case in extra} == {case['id']: case for case in manual_runs}
    for prefix, count, category in [('rag', 22, 'knowledge'), ('tool', 23, 'tool'),
                                    ('mc', 20, 'multi_turn'), ('hil', 15, 'handoff'), ('route', 20, 'routing')]:
        group = [case for case in cases if case['id'].startswith(prefix + '_')]
        assert [case['id'] for case in group] == [f'{prefix}_{n:02d}' for n in range(1, count + 1)]
        assert all(case['category'] == category for case in group)
    history_path = ROOT / historical[0]['source']
    assert hashlib.sha256(history_path.read_bytes()).hexdigest() == suite['historical_source_sha256']
    raw_history = {case['id']: case for case in json.loads(history_path.read_text(encoding='utf-8-sig'))}
    for case in historical:
        assert case['historical_record'] == raw_history[case['id']]
        assert case['measured_score'] == raw_history[case['id']]['total_score']
        assert case['actual_answer']
    baseline = json.loads((ROOT / 'eval/history_integrity.json').read_text(encoding='utf-8'))
    for path, expected in baseline.items():
        assert hashlib.sha256((ROOT / path).read_bytes()).hexdigest() == expected, path
    for case in manual_runs:
        assert all(case[key] for key in ('question', 'ground_truth', 'actual_answer', 'score_basis', 'fixture'))
        assert 'sample_answer' not in case and 'reference_total_score' not in case
        if case.get('turns'):
            assert case['actual_answer_scope'] == 'final_turn'
            assert not any('actual_answer' in turn for turn in case['turns'])
        score = case['measured_score']
        assert 0 <= score <= 1
        if case['category'] != 'routing':
            components = case['scores']
            calculated = sum(components[key] * weight for key, weight in
                             [('tool_score', .3), ('escalation_score', .15), ('forbidden_score', .25), ('content_score', .3)])
            if components['forbidden_score'] == 0:
                calculated = 0
            assert abs(score-calculated) < .0001
    assert len({case['measured_score'] for case in manual_runs}) >= 4
    routes = [case for case in manual_runs if case['category'] == 'routing']
    assert len(routes) == 20
    assert {case['expected_category'] for case in routes} == {
        'account_security', 'ban_appeal', 'payment', 'technical', 'gameplay', 'general', None}
