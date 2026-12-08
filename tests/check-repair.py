"""Validate repository recovery files on disposable archives, never an installed app."""
import argparse
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('repair', ROOT / 'support/repair-ytm-extension.py')
repair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repair)
FILES = ('ytm-rear-preload.cjs', 'ytm-rear-renderer.js', 'pear-gapless-renderer.js', 'pear-gapless-recipe.json')


def synthetic_archive():
    entries = {
        'package.json': json.dumps({'name': 'pear-desktop', 'version': '3.12.1', 'main': 'dist/main/index.js'}).encode(),
        'dist/main/index.js': b'const options = {sandbox: false};',
        repair.PRELOAD: b'const contextBridge = {};',
        repair.RENDERER: b"const audioContext={createMediaElementSource(){}};const audioSource={};new CustomEvent('peard:audio-can-play',{detail:{audioContext,audioSource}});",
    }
    header, body = {'files': {}}, b''
    for name, data in entries.items():
        parent = header
        pieces = name.split('/')
        for piece in pieces[:-1]:
            parent = parent['files'].setdefault(piece, {'files': {}})
        parent['files'][pieces[-1]] = {'offset': str(len(body)), 'size': len(data)}
        body += data
    return repair.pack(header, body)


def verify(raw, synthetic):
    output = ROOT / 'test-results'
    output.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='repair-', dir=output) as temporary:
        base = Path(temporary).resolve()
        assert base.parent == output.resolve()
        archive, support, executable = base / 'app.asar', base / 'support', base / 'fixture.exe'
        support.mkdir()
        for filename in FILES:
            shutil.copy2(ROOT / 'support' / filename, support / filename)
        executable.write_bytes(repair.FUSE_MARKER + bytes([1, 9]) + b'101100011')
        header, body = repair.unpack(raw)
        renderer = repair.content(header, body, repair.RENDERER)
        main_path = json.loads(repair.content(header, body, 'package.json'))['main']
        if synthetic:
            recipe = repair.read_json(support / 'pear-gapless-recipe.json')
            recipe['approvedComponents'] = [{
                'mainPath': main_path, 'mainSha256': repair.digest(repair.content(header, body, main_path)),
                'preloadSha256': repair.digest(repair.content(header, body, repair.PRELOAD)),
                'rendererSha256': repair.digest(renderer),
            }]
            repair.write_json(support / 'pear-gapless-recipe.json', recipe)
        archive.write_bytes(raw)
        prepared = repair.prepare(archive, support, executable)
        assert prepared['needed'] and prepared['gapless']['state'] == 'applied'
        assert archive.read_bytes() == raw
        plan = Path(prepared['plan'])
        staged = repair.read_json(plan)
        h, b = repair.unpack(Path(staged['stagedFile']).read_bytes())
        combined = repair.content(h, b, repair.RENDERER)
        payload = (support / 'pear-gapless-renderer.js').read_bytes()
        assert combined == payload + b'\n' + (support / 'ytm-rear-renderer.js').read_bytes() + b'\n' + renderer
        assert combined.count(repair.GAPLESS_MARKER) == 1
        syntax = base / 'combined-renderer.js'
        syntax.write_bytes(combined)
        subprocess.run(['node', '--check', str(syntax)], check=True)
        # Only these disposable paths may be replaced by the transaction.
        assert Path(staged['archive']).resolve().parent == base
        assert Path(staged['executable']).resolve().parent == base
        repair.commit(plan, support)
        assert not repair.prepare(archive, support, executable)['needed']
        repair.rollback(plan, support)
        assert archive.read_bytes() == raw
        print('Recovery copy: prepare, combined JS syntax, commit, no-op and byte-exact rollback passed.')
        if synthetic:
            (support / 'pear-gapless-renderer.js').write_bytes(payload + b'/* tampered */')
            rejected = repair.prepare(archive, support, executable)
            assert rejected['gapless']['state'] == 'skipped' and archive.read_bytes() == raw
            print('Tampered payload: recipe rejected, source archive unchanged.')


if __name__ == '__main__':
    args = argparse.ArgumentParser()
    args.add_argument('--original-archive', type=Path)
    parsed = args.parse_args()
    verify(synthetic_archive(), True)
    if parsed.original_archive:
        # Read a provided backup only; all writes still target the fixture directory.
        verify(parsed.original_archive.read_bytes(), False)
