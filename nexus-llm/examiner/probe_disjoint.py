"""Held-Out Probe Bot (the Examiner) — disjointness, proven by counted checks.

Law 1: disjointness is proven, not claimed. Each probe case is checked against every row of every exclusion source (the frozen
graded surfaces, the sealed held-out files, every training mix, every earlier probe set). Four checks, each counted per source:

  exact_prompt   normalized probe prompt == normalized source prompt                           (any source)
  exact_case     sha256(normalized prompt + prefix) == the same for a source eval case          (eval sources)
  near_prompt    word-n-gram Jaccard(probe prompt, source prompt) >= JACCARD_MIN, n = 3, or 1
                 when either prompt has fewer than 3 words                                      (frozen, sealed, mixes)
  span_8gram     any word 8-gram of the probe prompt appears in a source prompt OR row text     (frozen, sealed, mixes)

Earlier probe sets (freshness, law 4) are checked with exact_prompt and exact_case only: probes of the same skill are expected to
resemble each other; they must not repeat. For continuation probes (non-empty prefix) only exact_case counts there: the same
user prompt over different injected results is a different case.

Normalization: NFKC, lowercase, every run of non-alphanumerics -> one space, trimmed. Thresholds ride in the manifest.
Sources are streamed (169k-row mixes do not fit an all-n-gram index); the probe side is indexed instead, so the cost is one pass
per source. Source text is only hashed and compared; it is never written anywhere, so sealed files stay sealed (counts only).
"""
from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Iterable, Iterator

JACCARD_MIN = 0.5
SPAN_N = 8
NEAR_N = 3
_NONALNUM = re.compile(r"[^0-9a-z]+")


def normalize(s: str) -> str:
    return _NONALNUM.sub(" ", unicodedata.normalize("NFKC", s).lower()).strip()


def sha(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


def ngrams(words: list[str], n: int) -> set[tuple[str, ...]]:
    return {tuple(words[i:i + n]) for i in range(len(words) - n + 1)}


def near_grams(norm: str) -> set[tuple[str, ...]]:
    w = norm.split()
    return ngrams(w, NEAR_N) if len(w) >= NEAR_N else ngrams(w, 1)


def case_key(prompt: str, prefix: str) -> str:
    return sha(normalize(prompt) + "\x00" + prefix)


@dataclass
class Source:
    name: str
    path: str
    role: str  # 'frozen' | 'sealed' | 'mix' | 'probe-history'


def read_rows(path: str) -> Iterator[dict]:
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                o = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(o, dict):
                yield o


@dataclass
class Hits:
    exact_prompt: int = 0
    exact_case: int = 0
    near_prompt: int = 0
    span_8gram: int = 0
    rows_scanned: int = 0
    hit_ids: set = field(default_factory=set)

    def total(self) -> int:
        return self.exact_prompt + self.exact_case + self.near_prompt + self.span_8gram

    def as_dict(self) -> dict:
        return {"rows_scanned": self.rows_scanned, "exact_prompt": self.exact_prompt, "exact_case": self.exact_case,
                "near_prompt": self.near_prompt, "span_8gram": self.span_8gram, "probes_hit": len(self.hit_ids)}


class ProbeIndex:
    """Index over the probe side: normalized prompts, case keys, near-dup grams (inverted), 8-gram spans."""

    def __init__(self, probes: list[dict]):
        self.by_norm: dict[str, list[str]] = defaultdict(list)
        self.by_case: dict[str, list[str]] = defaultdict(list)
        self.grams: dict[str, set] = {}
        self.inv: dict[tuple, list[str]] = defaultdict(list)
        self.spans: dict[tuple, list[str]] = defaultdict(list)
        self.has_prefix: dict[str, bool] = {}
        for p in probes:
            self.has_prefix[p["id"]] = bool(p.get("prefix"))
            pid, norm = p["id"], normalize(p["prompt"])
            self.by_norm[norm].append(pid)
            self.by_case[case_key(p["prompt"], p.get("prefix", ""))].append(pid)
            g = near_grams(norm)
            self.grams[pid] = g
            for x in g:
                self.inv[x].append(pid)
            for s in ngrams(norm.split(), SPAN_N):
                self.spans[s].append(pid)

    def check(self, src: Source, rows: Iterable[dict]) -> Hits:
        h = Hits()
        fuzzy = src.role != "probe-history"
        for row in rows:
            h.rows_scanned += 1
            prompt = row.get("prompt")
            if not isinstance(prompt, str):
                continue
            norm = normalize(prompt)
            for pid in self.by_norm.get(norm, ()):
                # Freshness vs earlier probe sets: a continuation probe (non-empty prefix) repeats only if its prompt AND its injected
                # results repeat (exact_case below); the prompt alone is incidental there. Everywhere else a prompt match is a hit.
                if not fuzzy and self.has_prefix[pid]:
                    continue
                h.exact_prompt += 1; h.hit_ids.add(pid)
            if "prefix" in row:
                for pid in self.by_case.get(case_key(prompt, row.get("prefix") or ""), ()):
                    h.exact_case += 1; h.hit_ids.add(pid)
            if not fuzzy:
                continue
            g = near_grams(norm)
            cand = {pid for x in g for pid in self.inv.get(x, ())}
            for pid in cand:
                pg = self.grams[pid]
                if pg and g and len(pg & g) / len(pg | g) >= JACCARD_MIN and pid not in self.by_norm.get(norm, ()):
                    h.near_prompt += 1; h.hit_ids.add(pid)
            if self.spans:
                texts = [norm]
                t = row.get("text")
                if isinstance(t, str):
                    texts.append(normalize(t))
                for tx in texts:
                    w = tx.split()
                    for i in range(len(w) - SPAN_N + 1):
                        for pid in self.spans.get(tuple(w[i:i + SPAN_N]), ()):
                            h.span_8gram += 1; h.hit_ids.add(pid)
        return h


def check_all(probes: list[dict], sources: list[Source]) -> tuple[dict, set]:
    """Return ({source_name: counts}, ids of probes hit by any source)."""
    idx = ProbeIndex(probes)
    report, hit = {}, set()
    for src in sources:
        h = idx.check(src, read_rows(src.path))
        report[src.name] = {"role": src.role, "path_sha256": file_sha(src.path), **h.as_dict()}
        hit |= h.hit_ids
    return report, hit


def file_sha(path: str) -> str:
    d = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            d.update(chunk)
    return d.hexdigest()
