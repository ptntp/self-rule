#!/usr/bin/env python3
"""把 china_reject.list 列出的規則源合併成 china-media-reject.list。

- 任何一個規則源下載失敗（或內容不是規則）就整個停止，保留上一版，不會產生縮水的清單。
- 規則或規則源有變才改寫檔案；沒變就不動，避免只改時間的提交。
- 已被 DOMAIN-SUFFIX 涵蓋的 DOMAIN／DOMAIN-SUFFIX 會移除，攔截範圍不變。
- 本 repo 的檔案（例如 own.list）直接讀本機，不經 GitHub 快取，改完立即生效。

用法：在 repo 根目錄執行 python3 .github/scripts/merge_rules.py
"""

import re
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

CONFIG = Path("china_reject.list")
OUTPUT = Path("china-media-reject.list")
LOCAL_RE = re.compile(r"^https://raw\.githubusercontent\.com/ptntp/self-rule/(?:refs/heads/)?main/(.+)$")
RULE_RE = re.compile(r"^[A-Z][A-Z0-9-]*,\s*\S")
DOMAIN_RE = re.compile(r"^[\w.-]+$")  # \w 也接受中文等國際化網域
STAMP_RE = re.compile(r"^# 自動生成時間: (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})", re.M)
TAIPEI = timezone(timedelta(hours=8))
ATTEMPTS = 3
# 公開 repo 連續 60 天沒有活動時，GitHub 會停用排程；規則一直沒變時，每 30 天更新一次時間。
KEEPALIVE = timedelta(days=30)


def read_source(url):
    local = LOCAL_RE.match(url)
    if local:
        return Path(local.group(1)).read_text(encoding="utf-8")
    request = urllib.request.Request(url, headers={"User-Agent": "curl/8.5.0"})  # 沿用原本 curl 下載的識別
    for attempt in range(1, ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.read().decode("utf-8")
        except Exception as error:
            print(f"   第 {attempt} 次下載失敗：{error}")
            if attempt == ATTEMPTS:
                raise
            time.sleep(5 * attempt)


def content_lines(text):
    lines = (line.strip() for line in text.splitlines())
    return [line for line in lines if line and not line.startswith("#")]


def split_rule(rule):
    """回傳（類型, 值, 其他選項）。"""
    kind, value, *options = [part.strip() for part in rule.split(",")]
    return kind, value, frozenset(options)


def merge(lines):
    """去除重複、寫錯與已被涵蓋的規則。"""
    rules, suffixes, seen = [], {}, set()
    for line in lines:
        kind, value, options = split_rule(line)
        if kind in ("DOMAIN", "DOMAIN-SUFFIX"):
            value = value.lower()
            if not DOMAIN_RE.match(value):
                print(f"⚠️  略過寫錯的網域規則：{line}")
                continue
            if kind == "DOMAIN-SUFFIX":
                suffixes.setdefault(value, []).append(options)
            key = (kind, value, options)
        else:
            key = line
        if key not in seen:
            seen.add(key)
            rules.append((line, kind, value, options))

    def covered(kind, value, options):
        if kind not in ("DOMAIN", "DOMAIN-SUFFIX"):
            return False
        labels = value.split(".")
        start = 0 if kind == "DOMAIN" else 1
        parents = (".".join(labels[i:]) for i in range(start, len(labels)))
        # 帶有 extended-matching 之類選項的規則，只有上層也帶同樣選項時才算被涵蓋。
        return any(options <= parent for name in parents for parent in suffixes.get(name, ()))

    return sorted(line for line, *rule in rules if not covered(*rule))


def render(urls, rules, removed, now):
    return "\n".join([
        "# 中國媒體攔截規則集（自動合併）",
        f"# 自動生成時間: {now:%Y-%m-%d %H:%M:%S} CST",
        f"# 規則源配置: {CONFIG}",
        "",
        f"# 本次合併包含 {len(urls)} 個規則源：",
        *(f"#   - {url}" for url in urls),
        "",
        *rules,
        "",
        "# ====== 統計資訊 ======",
        f"# 最終規則數: {len(rules)} 條",
        f"# 重複、寫錯或已涵蓋而移除: {removed} 條",
        "",
    ])


def listed_sources(text):
    return [match.group(1) for match in re.finditer(r"^#   - .*?(https?://[^\s()]+)\)?$", text, re.M)]


def main():
    urls = [line for line in content_lines(CONFIG.read_text(encoding="utf-8")) if line.startswith("http")]
    if not urls:
        sys.exit(f"❌ {CONFIG} 裡沒有規則源網址")

    lines, failed = [], []
    for url in urls:
        print(f"⬇️  {url}")
        try:
            found = [line for line in content_lines(read_source(url)) if RULE_RE.match(line)]
        except Exception:
            failed.append(url)
            continue
        if not found:
            print("   內容裡沒有任何規則")
            failed.append(url)
            continue
        print(f"   {len(found)} 條")
        lines += found
    if failed:
        sys.exit(f"❌ {len(failed)} 個規則源失敗，保留上一版的 {OUTPUT}：\n" + "\n".join(failed))

    rules = merge(lines)
    now = datetime.now(TAIPEI)
    print(f"📊 合併前 {len(lines)} 條 → 合併後 {len(rules)} 條")

    if OUTPUT.exists():
        old = OUTPUT.read_text(encoding="utf-8")
        stamp = STAMP_RE.search(old)
        age = now - datetime.strptime(stamp.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=TAIPEI) if stamp else KEEPALIVE
        if content_lines(old) == rules and listed_sources(old) == urls and age < KEEPALIVE:
            print("📝 規則沒有變更，不改寫檔案")
            return
    OUTPUT.write_text(render(urls, rules, len(lines) - len(rules), now), encoding="utf-8")
    print(f"✅ 已更新 {OUTPUT}")


if __name__ == "__main__":
    main()
