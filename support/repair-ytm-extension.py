"""Transactional MR4 extension reapplication for compatible Pear Desktop archives."""
import argparse
import hashlib
import json
import pathlib
import re
import shutil
import struct
import sys

FUSE_MARKER = b'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
PRELOAD = 'dist/preload/preload.cjs'
RENDERER = 'dist/renderer/youtube-music.iife.js'
GAPLESS_MARKER = b'/* Local Pear queue gapless v1.'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def unpack(raw):
    if len(raw) < 16 or struct.unpack_from('<I', raw)[0] != 4:
        raise ValueError('Unsupported ASAR header; no app files were changed.')
    header_size = struct.unpack_from('<I', raw, 4)[0]
    json_size = struct.unpack_from('<I', raw, 12)[0]
    if not (0 < json_size <= header_size - 8 and 8 + header_size <= len(raw)):
        raise ValueError('Invalid ASAR lengths; no app files were changed.')
    header = json.loads(raw[16:16 + json_size])
    return header, raw[8 + header_size:]


def entry(header, name):
    item = header
    for part in name.split('/'):
        item = item['files'][part]
    return item


def content(header, body, name):
    item = entry(header, name)
    if item.get('unpacked') or 'offset' not in item:
        raise ValueError('Unsupported packed app layout: ' + name)
    start, size = int(item['offset']), item['size']
    if start < 0 or size < 0 or start + size > len(body):
        raise ValueError('Invalid ASAR entry: ' + name)
    return body[start:start + size]


def pack(header, body):
    serialized = json.dumps(header, ensure_ascii=False, separators=(',', ':')).encode('utf8')
    payload = struct.pack('<I', len(serialized)) + serialized
    payload += b'\0' * (-len(payload) % 4)
    header_pickle = struct.pack('<I', len(payload)) + payload
    return struct.pack('<II', 4, len(header_pickle)) + header_pickle + body


def read_json(path):
    return json.loads(path.read_text('utf-8-sig'))


def write_json(path, value):
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_text(json.dumps(value, indent=2), encoding='utf8')
    temporary.replace(path)


def gapless_payload(support, renderer, preload, main_name, main):
    recipe_path = support / 'pear-gapless-recipe.json'
    if not recipe_path.is_file():
        return None, {'state': 'unconfigured'}
    try:
        recipe = read_json(recipe_path)
        payload = (support / 'pear-gapless-renderer.js').read_bytes()
        if (recipe['schema'] != 1 or not payload.startswith(GAPLESS_MARKER)
                or digest(payload) != recipe['payloadSha256']):
            raise ValueError('Patch source or recipe does not match its verified hash.')
        components = {
            'mainPath': main_name, 'mainSha256': digest(main),
            'preloadSha256': digest(preload), 'rendererSha256': digest(renderer),
        }
        if components not in recipe['approvedComponents']:
            return None, {'state': 'skipped', 'reason': 'The new app code has not been verified for gapless playback.'}
        return payload, {'state': 'applied'}
    except (OSError, KeyError, TypeError, ValueError):
        return None, {'state': 'skipped', 'reason': 'The local gapless recipe or patch file failed verification.'}


def prepare(archive, support, executable):
    raw = archive.read_bytes()
    source_hash = digest(raw)
    manifest_file = support / 'ytm-extension.json'
    if manifest_file.exists():
        manifest = read_json(manifest_file)
        if source_hash == manifest.get('patchedSha256'):
            gapless = manifest.get('gapless')
            if gapless is None:
                header, body = unpack(raw)
                renderer = content(header, body, RENDERER)
                gapless = {'state': 'applied' if GAPLESS_MARKER in renderer else 'unconfigured'}
            return {'needed': False, 'appVersion': manifest['appVersion'], 'gapless': gapless}

    header, body = unpack(raw)
    package = json.loads(content(header, body, 'package.json'))
    if package.get('name') not in ('youtube-music', 'pear-desktop'):
        raise ValueError('This archive is not the supported YouTube Music / Pear Desktop app.')
    version = package.get('version', '')
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?', version):
        raise ValueError('Unsupported application version string.')
    renderer = content(header, body, RENDERER)
    preload = content(header, body, PRELOAD)
    main_name = package.get('main', '').removeprefix('./')
    main = content(header, body, main_name)
    if b'mr4RearControl' in renderer or b'mr4RearControl' in preload or GAPLESS_MARKER in renderer:
        raise ValueError('An unrecognized MR4 patch is already present; refusing to stack extensions.')
    match = re.search(rb'new\s+CustomEvent\s*\(\s*([\x27\x22`])peard:audio-can-play\1', renderer)
    if (not match or b'audioContext' not in renderer[match.start():match.start() + 1000]
            or b'audioSource' not in renderer[match.start():match.start() + 1000]
            or b'createMediaElementSource' not in renderer):
        raise ValueError('Pear Desktop changed its audio hook; automatic repair stopped before changing the app.')
    if b'contextBridge' not in preload or not re.search(rb'sandbox\s*:\s*(?:false|!1)', main):
        raise ValueError('The app preload structure changed; automatic repair cannot be validated.')
    binary = executable.read_bytes()
    position = binary.find(FUSE_MARKER)
    if position < 0:
        raise ValueError('Could not inspect the app integrity settings; no app files were changed.')
    wire = binary[position + len(FUSE_MARKER):]
    if len(wire) < 7 or wire[0] != 1 or wire[1] < 5 or wire[6] != ord('0'):
        raise ValueError('The app enables ASAR integrity validation; it will not be bypassed.')

    gapless, gapless_status = gapless_payload(support, renderer, preload, main_name, main)
    rear_preload = (support / 'ytm-rear-preload.cjs').read_bytes()
    support_token = b'__PEAR_SUPPORT_JSON__'
    if rear_preload.count(support_token) != 1:
        raise ValueError('The local preload template is missing its support directory placeholder.')
    rear_preload = rear_preload.replace(
        support_token, json.dumps(str(support.resolve()), ensure_ascii=True).encode('ascii'))
    updated_entries = {
        PRELOAD: rear_preload.replace(b'__MR4_APP_VERSION__', version.encode('ascii')) + b'\n' + preload,
        RENDERER: (support / 'ytm-rear-renderer.js').read_bytes() + b'\n' + renderer,
    }
    if gapless is not None:
        updated_entries[RENDERER] = gapless + b'\n' + updated_entries[RENDERER]
    for name, updated in updated_entries.items():
        item = entry(header, name)
        item['offset'], item['size'] = str(len(body)), len(updated)
        block_size = item.get('integrity', {}).get('blockSize', 4194304)
        if block_size <= 0:
            raise ValueError('Invalid ASAR integrity block size.')
        item['integrity'] = {
            'algorithm': 'SHA256', 'hash': digest(updated), 'blockSize': block_size,
            'blocks': [digest(updated[pos:pos + block_size]) for pos in range(0, len(updated), block_size)],
        }
        body += updated
    patched = pack(header, body)
    # Parse staged data before creating any replacement for the installed app.
    staged_header, staged_body = unpack(patched)
    for name in updated_entries:
        data = content(staged_header, staged_body, name)
        if digest(data) != entry(staged_header, name)['integrity']['hash']:
            raise ValueError('The staged extension failed integrity verification.')

    staging = support / 'staging'
    staging.mkdir(exist_ok=True)
    staged_file = staging / (source_hash + '.asar')
    staged_file.write_bytes(patched)
    backup = support / 'app-backups' / (version + '-' + source_hash[:16] + '.asar')
    plan = {
        'needed': True, 'appVersion': version, 'archive': str(archive), 'executable': str(executable),
        'originalArchive': str(backup), 'originalSha256': source_hash,
        'executableSha256': digest(binary), 'gapless': gapless_status,
        'patchedSha256': digest(patched), 'patchedBytes': len(patched),
        'changedEntries': list(updated_entries), 'stagedFile': str(staged_file),
    }
    plan_file = staging / 'repair-plan.json'
    write_json(plan_file, plan)
    return {'needed': True, 'appVersion': version, 'plan': str(plan_file), 'gapless': gapless_status}


def commit(plan_file, support):
    plan = read_json(plan_file)
    archive, staged, backup = map(pathlib.Path, (plan['archive'], plan['stagedFile'], plan['originalArchive']))
    raw, patched = archive.read_bytes(), staged.read_bytes()
    if digest(raw) != plan['originalSha256']:
        raise ValueError('The app changed during repair preparation; nothing was replaced.')
    if plan.get('executableSha256') and digest(pathlib.Path(plan['executable']).read_bytes()) != plan['executableSha256']:
        raise ValueError('The app executable changed during repair preparation; nothing was replaced.')
    if digest(patched) != plan['patchedSha256']:
        raise ValueError('The staged extension changed; nothing was replaced.')
    backup.parent.mkdir(exist_ok=True)
    if backup.exists():
        if digest(backup.read_bytes()) != plan['originalSha256']:
            raise ValueError('An existing app backup does not match; nothing was replaced.')
    else:
        backup.write_bytes(raw)
    previous_manifest = support / 'staging' / 'manifest-before-repair.json'
    manifest_file = support / 'ytm-extension.json'
    if manifest_file.exists():
        shutil.copy2(manifest_file, previous_manifest)
    replacement = archive.with_name(archive.name + '.mr4-repairing')
    replacement.write_bytes(patched)
    try:
        replacement.replace(archive)
        if digest(archive.read_bytes()) != plan['patchedSha256']:
            raise ValueError('Installed extension hash verification failed.')
        manifest = {k: v for k, v in plan.items() if k not in ('needed', 'stagedFile')}
        write_json(manifest_file, manifest)
    except Exception:
        archive.write_bytes(raw)
        if previous_manifest.exists():
            shutil.copy2(previous_manifest, manifest_file)
        raise
    staged.unlink()
    return {'repaired': True, 'appVersion': plan['appVersion'], 'gapless': plan.get('gapless')}


def rollback(plan_file, support):
    plan = read_json(plan_file)
    archive, backup = pathlib.Path(plan['archive']), pathlib.Path(plan['originalArchive'])
    if digest(archive.read_bytes()) != plan['patchedSha256']:
        raise ValueError('The app changed after repair; rollback will not overwrite it.')
    original = backup.read_bytes()
    if digest(original) != plan['originalSha256']:
        raise ValueError('The update backup failed verification; rollback stopped.')
    archive.write_bytes(original)
    previous_manifest = support / 'staging' / 'manifest-before-repair.json'
    if previous_manifest.exists():
        shutil.copy2(previous_manifest, support / 'ytm-extension.json')
    return {'rolledBack': True, 'appVersion': plan['appVersion']}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('prepare', 'commit', 'rollback'))
    parser.add_argument('--archive', type=pathlib.Path)
    parser.add_argument('--executable', type=pathlib.Path)
    parser.add_argument('--support', type=pathlib.Path, required=True)
    parser.add_argument('--plan', type=pathlib.Path)
    args = parser.parse_args()
    if args.action == 'prepare':
        result = prepare(args.archive, args.support, args.executable)
    elif args.action == 'commit':
        result = commit(args.plan, args.support)
    else:
        result = rollback(args.plan, args.support)
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
