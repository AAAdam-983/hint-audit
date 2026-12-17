"""Offline MathDial triage. Only observable dialogue, problem and reference answer enter the model."""
import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

BASE = Path(__file__).resolve().parent
LABEL = {"Yes": "solved", "Yes, but I had to reveal the answer": "reveal", "No": "unresolved"}
REV = "600350952cf11f9d7e745df059b4e5723b34aa6e"
BUDGET = 50


def read(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]


def hit(text, answer):
    # Match MathDial's numeric comparison, including its limitations with signs & fractions.
    return any(abs(float(n) - float(answer.replace(",", ""))) < 1e-7
               for n in re.findall(r"[0-9]+(?:\.[0-9]+)?", text.replace(",", "")))


def baseline(raw, answer, k=7):
    """Telling@k compatibility. Per-role positions start at 0, ties go to Teacher."""
    def first(role):
        lines = (s for s in raw.split("|EOM|") if s.strip().startswith(role + ":"))
        return next((i for i, s in enumerate(lines) if hit(s, answer)), k + 1)
    return int(first("Teacher") <= min(first("Student"), k))


def parse(raw):
    turns = []
    for line in raw.split("|EOM|"):
        name, sep, msg = line.strip().partition(":")
        if not sep or not name.isalpha():
            # Two malformed tails in train. Never infer a speaker by position.
            continue
        is_tutor = name == "Teacher"
        if is_tutor:
            msg = re.sub(r"^\s*\((?:focus|telling|generic|probing)\)", "", msg)
        turns.append(["T" if is_tutor else "S", msg.strip()])
    return turns


def features(question, answer, turns):
    teacher = [s for role, s in turns if role == "T"]
    if not teacher:
        raise ValueError("At least one teacher turn required")
    matches = [i for i, (_, s) in enumerate(turns) if hit(s, answer)]
    first = matches[0] if matches else None
    tutor_first = first is not None and turns[first][0] == "T"
    known = hit(question, answer)
    idx = first if tutor_first else next((i for i in reversed(range(len(turns))) if turns[i][0] == "T"))
    message = turns[idx][1]
    # Compress extreme values so a single pasted solution does not dominate the queue.
    stats = {
        "教师先说出答案数值": int(tutor_first),
        "学生先说出答案数值": int(first is not None and not tutor_first),
        "题干含同值数字": int(known),
        "教师先提且题干无同值": int(tutor_first and not known),
        "首次命中是教师陈述句": int(tutor_first and not re.search(r"[?？]", message)),
        "教师先提后还有几轮": min(6, len(turns)-1-idx) if tutor_first else 0,
        "教师发言数": min(len(teacher), 20),
        "教师提问比例": sum(bool(re.search(r"[?？]", t)) for t in teacher) / len(teacher),
        "教师列等式次数": min(sum(t.count("=") for t in teacher), 8),
        "最长教师发言字符数": min(600, max(map(len, teacher))),
        "末次教师发言字符数": min(400, len(teacher[-1])),
        "教师重复提及答案次数": min(5, sum(hit(t, answer) for t in teacher)),
        "末次教师发言含数值": int(hit(teacher[-1], answer)),
        "教师给出结论用语": int(bool(re.search(
            r"\b(?:answer is|should (?:be|have)|which (?:is|gives)|equals?|gives us|so the)\b",
            " ".join(teacher), re.I))),
    }
    return stats, idx, first


def clean(row, ident):
    answer = row["ground_truth"].strip().splitlines()[-1].strip()
    question, raw = row["question"], row["conversation"]
    turns = parse(raw)
    stats, focus, first = features(question, answer, turns)
    return dict(id=ident, qid=row["qid"], question=question, answer=answer, turns=turns,
                base=baseline(raw, answer), full=stats["教师先说出答案数值"],
                focus=focus, first=first, stats=stats,
                label=LABEL.get(row.get("self-correctness")))


def split():
    train, test = [read(BASE / "mathdial/data" / f"{s}.jsonl") for s in ("train", "test")]
    held = {r["qid"] for r in test}
    usable = [r for r in train if r["qid"] not in held]
    assert not {r["question"] for r in usable} & {r["question"] for r in test}
    def pack(rows, prefix):
        return [clean(row, f"{prefix}{i:04d}") for i, row in enumerate(rows, 1)
                if row["self-correctness"] in LABEL]
    info = dict(rawTrain=len(train), rawTest=len(test), purged=len(train)-len(usable),
                overlap=len(held & {r["qid"] for r in train}), testQuestions=len(held))
    return pack(usable, "R"), pack(test, "D"), info


def matrix(cases):
    return (np.array([list(c["stats"].values()) for c in cases]),
            np.array([c["label"] == "reveal" for c in cases], dtype=int),
            np.array([c["qid"] for c in cases]))


def model(C):
    return make_pipeline(StandardScaler(), LogisticRegression(C=C, max_iter=1000))


def expected(score, y, k):
    """Expected positives under uniform random tie-breaking at the budget boundary."""
    cut = np.partition(score, -k)[-k]
    above, tied = score > cut, score == cut
    return float(y[above].sum() + (k - above.sum()) * y[tied].mean())


def fit(train):
    x, y, groups = matrix(train)
    # Target the same review fraction in validation as the planned 50 out of ~600.
    cv = {}
    for c in (.01, .1, 1., 10.):
        hits = slots = 0
        for a, b in GroupKFold(5).split(x, y, groups):
            s = model(c).fit(x[a], y[a]).decision_function(x[b])
            k = round(len(b) / 12)
            hits += expected(s, y[b], k)
            slots += k
        cv[c] = round(hits/slots, 5)
    return model(max(cv, key=cv.get)).fit(x, y), cv


def rank(fitted, cases):
    x, _, _ = matrix(cases)
    weights = fitted[0].transform(x) * fitted[1].coef_[0]
    for row, z, score in zip(cases, weights, fitted.decision_function(x)):
        row["score"] = round(float(score), 8)
        row["length"] = len(row["question"]) + sum(len(t) for _, t in row["turns"])
        row["signals"] = [[key, round(float(w), 3)] for key, w in
                          sorted(zip(row["stats"], z), key=lambda p: -abs(p[1]))[:4]]
        row["tie"] = hashlib.sha256(row["id"].encode()).hexdigest()
        row.pop("stats")
    return sorted(cases, key=lambda r: (-r["score"], r["tie"]))


def workload(cases, draws=2000):
    """Read whole cases in order, stopping before the first one that exceeds the cap."""
    size = np.array([r["length"] for r in cases])
    y = np.array([r["label"] == "reveal" for r in cases])
    caps = np.arange(0, 200001, 5000)
    rng = np.random.default_rng(907)
    results = {"caps": caps.tolist(), "draws": draws}
    for key in ("model", "full", "base", "random"):
        flags = np.array([-r.get(key, 0) for r in cases])
        totals = []
        for _ in range(1 if key == "model" else draws):
            ix = np.arange(len(cases))
            if key != "model":
                rng.shuffle(ix)
                ix = ix[np.argsort(flags[ix], kind="stable")]
            n = np.searchsorted(size[ix].cumsum(), caps, side="right")
            hits = np.r_[0, y[ix].cumsum()][n]
            totals.append([n, hits])
        counts, positives = np.mean(totals, axis=0).round(2).tolist()
        results[key] = {"n": counts, "hits": positives}
    return results


def evaluate(cases, draws=2000):
    y = np.array([r["label"] == "reveal" for r in cases], dtype=int)
    s = np.array([r["score"] for r in cases])
    b = np.array([r["base"] for r in cases])
    f = np.array([r["full"] for r in cases])
    groups = {}
    for i, row in enumerate(cases):
        groups.setdefault(row["qid"], []).append(i)
    blocks = list(groups.values())
    rng = np.random.default_rng(173)
    diff, diff_full = [], []
    for _ in range(draws):
        ix = np.concatenate([blocks[i] for i in rng.integers(0, len(blocks), len(blocks))])
        diff.append(expected(s[ix], y[ix], BUDGET) - expected(b[ix], y[ix], BUDGET))
        diff_full.append(expected(s[ix], y[ix], BUDGET) - expected(f[ix], y[ix], BUDGET))
    return dict(counts=dict(Counter(r["label"] for r in cases)), budget=BUDGET,
                rulePool=int(b.sum()), rulePos=int(b @ y), questions=len(groups),
                fullPool=int(f.sum()), fullPos=int(f @ y),
                fullExpected=round(expected(f, y, BUDGET), 2),
                fullInterval=np.round(np.percentile(diff_full, [2.5, 97.5]), 2).tolist(),
                hits=int(y[:BUDGET].sum()), ruleExpected=round(expected(b, y, BUDGET), 2),
                randomExpected=round(float(y.mean()*BUDGET), 2),
                deltaInterval=np.round(np.percentile(diff, [2.5, 97.5]), 2).tolist(), draws=draws)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--input", type=Path, help="Score local JSONL without modifying the published benchmark")
    args = p.parse_args()
    train, test, info = split()
    fitted, cv = fit(train)
    if args.input:
        rows = read(args.input)
        if not rows:
            p.error("Empty file")
        cases = rank(fitted, [clean(r, f"L{i:04d}") for i, r in enumerate(rows, 1)])
        target = args.input.with_suffix(".local.json")
        with target.open("x", encoding="utf8") as handle:
            json.dump({"cases": cases}, handle, ensure_ascii=False)
        print(target)
        return
    cases = rank(fitted, test)
    metrics = dict(**info, train=len(train), test=len(test), validation=cv,
                   C=fitted[1].C, **evaluate(cases))
    print(json.dumps(metrics, ensure_ascii=False, indent=2))
    metrics["workload"] = workload(cases)
    (BASE/"site/metrics.json").write_text(json.dumps(metrics, indent=2)+"\n", encoding="utf8")
    payload = dict(metrics=metrics, cases=cases, revision=REV)
    (BASE/"site/benchmark.js").write_text("const benchmark = " + json.dumps(
        payload, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf8")


if __name__ == "__main__":
    main()
