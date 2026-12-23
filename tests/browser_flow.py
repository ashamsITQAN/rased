"""Opt-in Chrome test. Run from the project root with a fresh output path."""
import csv
import hashlib
import http.server
import io
import json
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import serve


def verify(files, audio):
    assert len(files) == 12
    doc = json.loads(files["001.json"])
    assert doc == json.loads(files["001.min.json"])
    assert json.loads(files["001.qua.json"]) == json.loads(files["001.qua.min.json"])
    assert doc["audio_sha256"] == hashlib.sha256(audio.read_bytes()).hexdigest()
    assert [a["ayah_number"] for a in doc["ayahs"]] == list(range(1, 8))
    assert not doc["not_timed"]
    groups = doc["breath_groups"]
    assert doc["total_breath_groups"] == len(groups)
    assert files["001.srt"].count("-->") == files["001.vtt"].count("-->") == len(groups)
    assert len(list(csv.DictReader(io.StringIO(files["001.csv"])))) == len(groups)
    for g in groups:
        assert 0 <= g["start_time"] < g["end_time"] <= doc["audio_duration"]
        if doc["recitation_type"] == "teaching":
            assert g["turn"] == ("repeat" if g["is_repetition"] else "sheikh")
    words = [w for a in doc["ayahs"] for w in a["words"]]
    assert all(0 <= w["start"] < w["end"] <= doc["audio_duration"] for w in words)
    if doc["audio_sha256"] == "f0f79f77636cb7d71e78a247637a30ce85a64ec6a725a5e513520fd66cd5a4e1":
        assert [w["word_index"] for w in doc["ayahs"][2]["words"]] == [1, 2, 1, 2]
        assert doc["total_repetitions"] == 7 and len(groups) == 14
    print("Groups", len(groups), "words", len(words), "verse 3", [w["word_index"] for w in doc["ayahs"][2]["words"]])


def reopen_and_edit(page):
    page.evaluate("""async () => {
        const dir = await window.showDirectoryPicker();
        const audio = await dir.getFileHandle('001.mp3', {create:true});
        const writer = await audio.createWritable();
        await writer.write(document.querySelector('#file').files[0]);
        await writer.close();
        const fh = await (await dir.getDirectoryHandle('timing')).getFileHandle('001.json');
        const queue = [fh, audio];
        window.showOpenFilePicker = async () => [queue.shift()];
    }""")
    old = page.locator(".ed-save").element_handle()
    page.locator("#openrev").click()
    old.wait_for_element_state("hidden")
    page.locator(".ed-save").wait_for()
    page.locator(".ed-load").wait_for(state="detached")
    page.keyboard.press("ArrowRight")
    start = page.get_by_label("البداية بالثواني", exact=True)
    changed = round(float(start.input_value()) + 0.02, 2)
    start.fill(str(changed))
    start.press("Tab")
    page.locator(".ed-save.dirty").wait_for()
    page.locator(".ed-save").click()
    page.locator(".ed-dirty").filter(has_text="✓").wait_for()
    edited = page.evaluate("""async () => {
        const dir = await (await window.showDirectoryPicker()).getDirectoryHandle('timing');
        return JSON.parse(await (await (await dir.getFileHandle('001.json')).getFile()).text());
    }""")
    assert edited["hand_spans"] and edited["ayahs"][0]["words"][0]["start"] == changed
    if edited["recitation_type"] == "teaching":
        assert all(g["turn"] for g in edited["breath_groups"])
    print("Reopening, editing and saving passed")


def run(page, folder, engine, port):
    # Use real browser files in an isolated origin-private directory instead of OS dialogs.
    page.add_init_script("""window.showDirectoryPicker = async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle("test", {create:true});""")
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)[:140]))
    page.on("requestfailed", lambda request: print("Request failed:", urlsplit(request.url).hostname, request.failure))
    page.on("response", lambda r: print(r.status, urlsplit(r.url).hostname) if r.status >= 400 else None)
    page.goto(f"http://localhost:{port}/", wait_until="domcontentloaded")
    status = page.locator("#status")
    try:
        page.locator("#surah option").nth(114).wait_for(state="attached", timeout=45000)
        assert page.locator("#engine").input_value() == "quranlab"
        assert page.locator("#verifytiming").is_checked()
        if engine:
            page.locator("#engine").select_option(engine, force=True)
        print("Engine", page.locator("#engine").input_value())
        audio = Path("001.mp3").resolve()
        page.locator("#file").set_input_files(audio)
        page.wait_for_function("document.querySelector('#surah').value === '1'")
        page.locator("#one").click()
        page.locator("#savefmtall").click()
        page.locator("#savetpl").fill("{audio}")
        page.locator("#saveoutdir").fill("timing")
        page.locator("#savego").click()
        last = None
        deadline = time.monotonic() + 360
        while not page.locator(".ed-save").is_visible():
            current = status.inner_text()
            if current != last:
                print(current[:240])
                last = current
            if time.monotonic() > deadline:
                raise RuntimeError("Timing did not finish")
            if page.locator("#one").is_enabled():
                page.locator(".ed-save").wait_for(timeout=10000)
                break
            page.wait_for_timeout(1000)
        page.locator(".ed-load").wait_for(state="detached")
        page.locator(".ed-save").click()
        page.locator(".ed-dirty").filter(has_text="✓").wait_for()
        files = page.evaluate("""async () => {
          const dir = await (await window.showDirectoryPicker()).getDirectoryHandle('timing');
          const data = {};
          for await (const [name,handle] of dir.entries()) data[name] = await (await handle.getFile()).text();
          return data;
        }""")
        print("Files", list(files))
        for name, content in files.items():
            assert Path(name).name == name and content.strip()
            (folder / name).write_text(content, encoding="utf8", newline="")
        verify(files, audio)
        check = json.loads(files["001.json"]).get("timing_check")
        if engine == "tilawa-lite":
            assert check is None
        else:
            assert check and check["engine"] == "tilawa-lite" and check["status"] == "checked"
        page.locator("#editor button").filter(has_text="تصدير").first.click()
        page.locator("#expfmt").select_option("srt")
        with page.expect_download() as event:
            page.locator("#expgo").click()
        target = folder / "export.srt"
        event.value.save_as(target)
        assert target.read_bytes() == (folder / "001.srt").read_bytes()
        print("Export passed")
        reopen_and_edit(page)
        page.locator("#pick").click()
        page.locator("#batchexport").click()
        page.locator("#expfmt").select_option("srt")
        page.locator("#expgo").click()
        status.filter(has_text="تم تصدير ١ ملف").wait_for()
        batch = page.evaluate("""async () => {
            const dir = await (await window.showDirectoryPicker()).getDirectoryHandle('timing');
            const exports = await dir.getDirectoryHandle('export_srt');
            const files = [];
            for await (const name of exports.keys()) files.push(name);
            return files;
        }""")
        assert len(batch) == 1 and batch[0].endswith(".srt")
        print("Batch export passed")
        assert not errors, errors
    finally:
        print(status.inner_text()[:400])


if __name__ == "__main__":
    folder = Path(sys.argv[1]).resolve()
    folder.mkdir(parents=True, exist_ok=False)
    handler = serve.make_handler()
    handler.log_message = lambda *args: None
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as playwright:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = playwright.chromium.launch(channel="chrome", headless=True, args=["--mute-audio"])
        try:
            run(browser.new_page(), folder, sys.argv[2] if len(sys.argv) > 2 else None, server.server_port)
        finally:
            browser.close()
            server.shutdown()
