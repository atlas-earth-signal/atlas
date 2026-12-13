# ==============================
# 地理データ生成の共通部品
# ==============================
# ------------------
# 入力サイズ上限付き読み取り、ダウンロード、原子的な出力書き込み。
# 途中失敗で生成物を壊したり、巨大入力でメモリを圧迫したりしない。
# ------------------
import os
import tempfile
import urllib.request

MAX_INPUT_BYTES = 512 * 1024 * 1024
MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024


def read_capped(path, limit=MAX_INPUT_BYTES):
    size = os.path.getsize(path)
    if size > limit:
        raise ValueError(f"入力ファイルが大きすぎます: {path}（{size} バイト）")
    with open(path, "rb") as fh:
        return fh.read()


def download_capped(url, timeout=300, limit=MAX_DOWNLOAD_BYTES):
    req = urllib.request.Request(url, headers={"User-Agent": "ATLAS data builder"})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        declared = res.headers.get("Content-Length")
        if declared and int(declared) > limit:
            raise ValueError(f"ダウンロードサイズが上限を超えました: {url}")
        chunks = []
        total = 0
        while True:
            chunk = res.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise ValueError(f"ダウンロードサイズが上限を超えました: {url}")
            chunks.append(chunk)
        return b"".join(chunks)


def atomic_write(path, data, mode="w", encoding="utf-8"):
    directory = os.path.dirname(os.path.abspath(path))
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix=".tmp-", suffix=".part")
    try:
        with os.fdopen(fd, mode, encoding=encoding if "b" not in mode else None) as fh:
            fh.write(data)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
