"""把客服写好答案的「待改进问题」导出为评测题：python scripts/export_improvements.py

写入 eval/improvements.json（不入库），之后 python eval/evaluate.py --category imp 单独重测。
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from dotenv import load_dotenv

load_dotenv(ROOT / ".env")


def to_case(row: dict) -> dict:
    case = {"id": f"imp_{row['id']}", "user_id": row["player_uid"], "category": "improvement",
            "question": row["question"], "ground_truth": row["correct_answer"], "fixture": row["cause"]}
    if row["cause"] == "should_handoff":
        case["must_escalate"] = True
    return case


if __name__ == "__main__":
    from app.repositories.improvements import list_cases

    cases = [to_case(row) for row in list_cases()]
    path = ROOT / "eval" / "improvements.json"
    path.write_text(json.dumps(cases, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"导出 {len(cases)} 题 → {path}")
