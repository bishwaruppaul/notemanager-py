import sys
import os
import json
import glob
import shutil
import time
import threading
import urllib.request
import uuid
import re
from datetime import datetime
from urllib.parse import unquote

from flask import Flask, request, jsonify, render_template, send_from_directory
from werkzeug.utils import secure_filename
import markdown as md_lib


APP_VERSION = '0.0.0'
REPO = 'bishwaruppaul/notemanager-py'

last_heartbeat = time.time()
HEARTBEAT_TIMEOUT = 120

_update_cache = {'data': None, 'time': 0}
UPDATE_CACHE_TTL = 3600

ASSETS_DIRNAME = '_assets'
ALLOWED_IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.avif'}
MAX_IMAGE_BYTES = 10 * 1024 * 1024


def get_base_dir():
    if getattr(sys, 'frozen', False):
        return os.path.dirname(sys.executable)
    return os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))


def get_resource_dir():
    if getattr(sys, 'frozen', False):
        return sys._MEIPASS
    return os.path.dirname(os.path.abspath(__file__))


def _get_version():
    try:
        base = get_resource_dir()
        with open(os.path.join(base, 'VERSION')) as f:
            return f.read().strip()
    except Exception:
        return '0.0.0'


APP_VERSION = _get_version()
NOTES_DIR = os.path.join(get_base_dir(), 'notes')
app = Flask(
    __name__,
    template_folder=os.path.join(get_resource_dir(), 'templates'),
    static_folder=os.path.join(get_resource_dir(), 'static'),
)


def ensure_notes_dir():
    os.makedirs(NOTES_DIR, exist_ok=True)


def ensure_assets_dir():
    os.makedirs(os.path.join(NOTES_DIR, ASSETS_DIRNAME), exist_ok=True)


def safe_note_id(note_id):
    note_id = (note_id or '').strip().replace('\\', '/')
    note_id = note_id.lstrip('/')
    parts = [p for p in note_id.split('/') if p and p not in ('.', '..')]
    if not parts:
        return ''
    # allow single-level folder/name like existing model
    cleaned = []
    for p in parts[:2]:
        p = p.replace(':', '-')
        cleaned.append(p)
    return '/'.join(cleaned)


def note_file_path(note_id):
    nid = safe_note_id(note_id)
    if not nid:
        return None
    fp = os.path.abspath(os.path.join(NOTES_DIR, nid + '.txt'))
    base = os.path.abspath(NOTES_DIR)
    if not (fp == base or fp.startswith(base + os.sep)):
        return None
    return fp


def note_asset_dir(note_id, create=False):
    nid = safe_note_id(note_id)
    if not nid:
        return None
    # store assets in a mirrored folder structure under notes/_assets/<note_id>/
    rel = nid.replace('/', os.sep)
    d = os.path.abspath(os.path.join(NOTES_DIR, ASSETS_DIRNAME, rel))
    base = os.path.abspath(os.path.join(NOTES_DIR, ASSETS_DIRNAME))
    if not (d == base or d.startswith(base + os.sep)):
        return None
    if create:
        os.makedirs(d, exist_ok=True)
    return d


def list_note_assets(note_id):
    d = note_asset_dir(note_id, create=False)
    if not d or not os.path.isdir(d):
        return []
    items = []
    for name in sorted(os.listdir(d)):
        full = os.path.join(d, name)
        if os.path.isfile(full):
            items.append(name)
    return items


def note_asset_path(note_id, filename, create_dir=False):
    d = note_asset_dir(note_id, create=create_dir)
    if not d:
        return None
    safe = secure_filename(os.path.basename(filename or ''))
    if not safe:
        return None
    full = os.path.abspath(os.path.join(d, safe))
    if not full.startswith(d + os.sep):
        return None
    return full


def rewrite_asset_urls(note_id, content, mode, target_note_id=None):
    """Rewrite asset URLs between stored-relative and API-served forms.

    Stored form:    _assets/<note_id>/<file>
    Served form:    /api/notes/<note_id>/assets/<file>
    """
    nid = safe_note_id(note_id)
    if not nid:
        return content or ''
    target = safe_note_id(target_note_id) or nid
    stored_prefix = f'{ASSETS_DIRNAME}/{nid}/'
    served_prefix = f'/api/notes/{nid}/assets/'
    stored_target = f'{ASSETS_DIRNAME}/{target}/'
    served_target = f'/api/notes/{target}/assets/'
    text = content or ''
    if mode == 'to_served':
        text = text.replace(stored_prefix, served_prefix)
        # also handle old stored form that already used target id
        if target != nid:
            text = text.replace(stored_target, served_target)
        return text
    if mode == 'to_stored':
        text = text.replace(served_prefix, stored_target)
        text = text.replace(stored_prefix, stored_target)
        if target != nid:
            text = text.replace(served_target, stored_target)
            # legacy/encoded variants
            text = text.replace(f'/api/notes/{target}/assets/'.replace('/', '%2F'), stored_target)
        return text
    return text


def render_markdown_content(note_id, content):
    prepared = rewrite_asset_urls(note_id, content or '', 'to_served')
    # Render GitHub-style task checkboxes as disabled HTML inputs for preview.
    def _todo_repl(m):
        indent = m.group(1)
        checked = m.group(2).lower() == 'x'
        rest = m.group(3)
        attrs = ' checked' if checked else ''
        return f'{indent}- <input type="checkbox" disabled{attrs}> {rest}'
    prepared = re.sub(r'(?m)^(\s*)- \[([ xX])\] (.*)$', _todo_repl, prepared)
    return md_lib.markdown(
        prepared,
        extensions=['extra', 'sane_lists', 'nl2br']
    )


def parse_note(filepath):
    with open(filepath, 'r', encoding='utf-8-sig') as f:
        lines = f.readlines()
    tags = []
    created = ''
    note_type = 'note'
    content_start = 0
    # Parse known header lines in order (backward compatible)
    i = 0
    while i < len(lines) and i < 5:
        line = lines[i].strip()
        if line.startswith('Tags:'):
            tags = [t for t in line[5:].strip().split() if t]
            i += 1
            content_start = i
            continue
        if line.startswith('Created:'):
            created = line[8:].strip()
            i += 1
            content_start = i
            continue
        if line.startswith('Type:'):
            raw = line[5:].strip().lower()
            if raw in ('note', 'todo'):
                note_type = raw
            i += 1
            content_start = i
            continue
        break
    while content_start < len(lines) and lines[content_start].strip() == '':
        content_start += 1
    content = ''.join(lines[content_start:]).rstrip('\n')
    return {'tags': tags, 'created': created, 'type': note_type, 'content': content}


def write_note(title, tags, created, content, folder='', note_type='note'):
    title = title.strip().replace('/', '-').replace('\\', '-')
    if not title:
        title = 'untitled'
    if folder:
        folder = folder.strip().replace('/', '-').replace('\\', '-')
        full_dir = os.path.join(NOTES_DIR, folder)
        os.makedirs(full_dir, exist_ok=True)
        full_path = os.path.join(full_dir, title + '.txt')
    else:
        full_path = os.path.join(NOTES_DIR, title + '.txt')
    tag_str = ' '.join(tags or [])
    content = content or ''
    note_type = 'todo' if str(note_type).lower() == 'todo' else 'note'
    if not content.endswith('\n'):
        content = content + '\n'
    with open(full_path, 'w', encoding='utf-8') as f:
        f.write(f'Tags: {tag_str}\n')
        f.write(f'Created: {created}\n')
        f.write(f'Type: {note_type}\n')
        f.write('\n')
        f.write(content)
    return f'{folder}/{title}' if folder else title


def get_note_list():
    ensure_notes_dir()
    notes = []
    for fp in sorted(glob.glob(os.path.join(NOTES_DIR, '**', '*.txt'), recursive=True), key=os.path.getmtime, reverse=True):
        rel = os.path.relpath(fp, NOTES_DIR)
        parts = rel.split(os.sep)
        if any(p.startswith('.') or p == ASSETS_DIRNAME for p in parts[:-1]):
            continue
        if len(parts) == 1:
            folder = ''
            fname = os.path.splitext(parts[0])[0]
            note_id = fname
        else:
            folder = parts[0]
            if folder.startswith('.') or folder == ASSETS_DIRNAME:
                continue
            fname = os.path.splitext(os.path.basename(parts[-1]))[0]
            note_id = f'{folder}/{fname}'
        try:
            parsed = parse_note(fp)
            raw_preview = parsed['content']
            if parsed.get('type') == 'todo':
                # make todo preview readable
                lines_preview = []
                for ln in raw_preview.splitlines():
                    m = re.match(r'^\s*-\s*\[( |x|X)\]\s*(.*)$', ln)
                    if m:
                        mark = 'x' if m.group(1).lower() == 'x' else ' '
                        lines_preview.append(f"[{mark}] {m.group(2).strip()}")
                    elif ln.strip():
                        lines_preview.append(ln.strip())
                raw_preview = ' '.join(lines_preview)
            preview = raw_preview[:120].replace('\n', ' ').strip()
            if len(raw_preview) > 120:
                preview += '...'
            notes.append({
                'id': note_id,
                'title': fname,
                'folder': folder,
                'tags': parsed['tags'],
                'created': parsed['created'],
                'type': parsed.get('type', 'note'),
                'preview': preview,
            })
        except Exception:
            notes.append({
                'id': note_id,
                'title': fname,
                'folder': folder,
                'tags': [],
                'created': '',
                'type': 'note',
                'preview': '',
            })
    return notes


def get_tag_list(notes=None):
    if notes is None:
        notes = get_note_list()
    tag_counts = {}
    for n in notes:
        for t in n['tags']:
            tag_counts[t] = tag_counts.get(t, 0) + 1
    return [{'tag': k, 'count': v} for k, v in sorted(tag_counts.items())]


def activity_monitor():
    while True:
        time.sleep(30)
        if time.time() - last_heartbeat > HEARTBEAT_TIMEOUT:
            os._exit(0)


threading.Thread(target=activity_monitor, daemon=True).start()


def _parse_semver(v):
    try:
        return [int(x) for x in v.lstrip('v').split('.')]
    except (ValueError, AttributeError):
        return []


def _version_gte(v1, v2):
    p1, p2 = _parse_semver(v1), _parse_semver(v2)
    max_len = max(len(p1), len(p2))
    p1 += [0] * (max_len - len(p1))
    p2 += [0] * (max_len - len(p2))
    return p1 >= p2


def check_for_update():
    global _update_cache
    now = time.time()
    if _update_cache['data'] is not None and now - _update_cache['time'] < UPDATE_CACHE_TTL:
        return _update_cache['data']
    url = f'https://api.github.com/repos/{REPO}/releases/latest'
    try:
        req = urllib.request.Request(url, headers={
            'User-Agent': 'NoteManagerPy',
            'Accept': 'application/vnd.github.v3+json',
        })
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read().decode())
            tag = data.get('tag_name', '')
            latest_ver = tag.lstrip('v')
            result = {
                'update_available': _version_gte(latest_ver, APP_VERSION) and latest_ver != APP_VERSION,
                'latest_version': latest_ver,
                'download_url': data.get('html_url', f'https://github.com/{REPO}/releases/latest'),
                'current_version': APP_VERSION,
                'error': None,
            }
            _update_cache = {'data': result, 'time': now}
            return result
    except Exception as e:
        result = {
            'update_available': False,
            'latest_version': '',
            'download_url': '',
            'current_version': APP_VERSION,
            'error': str(e),
        }
        _update_cache = {'data': result, 'time': now}
        return result


@app.route('/')
def index():
    return render_template('index.html', version=APP_VERSION)


@app.route('/api/notes')
def api_list_notes():
    notes = get_note_list()
    q = request.args.get('q', '').strip().lower()
    tag = request.args.get('tag', '').strip()
    folder = request.args.get('folder', '').strip()
    if q:
        notes = [n for n in notes if q in n['title'].lower() or q in ' '.join(n['tags']).lower()]
    if tag:
        notes = [n for n in notes if tag in n['tags']]
    if folder:
        notes = [n for n in notes if n['folder'] == folder]
    return jsonify(notes)


@app.route('/api/notes/<path:note_id>')
def api_get_note(note_id):
    note_id = safe_note_id(unquote(note_id))
    fp = note_file_path(note_id)
    if not fp or not os.path.exists(fp):
        return jsonify({'error': 'Note not found'}), 404
    parsed = parse_note(fp)
    parsed['id'] = note_id
    parsed['title'] = note_id.split('/', 1)[-1]
    parsed['folder'] = note_id.split('/', 1)[0] if '/' in note_id else ''
    parsed['content_html'] = render_markdown_content(note_id, parsed['content'])
    parsed['attachments'] = list_note_assets(note_id)
    parsed['type'] = parsed.get('type', 'note')
    return jsonify(parsed)


@app.route('/api/notes', methods=['POST'])
def api_create_note():
    data = request.get_json() or {}
    title = (data.get('title') or '').strip()
    tags = data.get('tags', []) or []
    content = data.get('content', '') or ''
    folder = (data.get('folder') or '').strip()
    note_type = (data.get('type') or 'note').lower()
    if note_type not in ('note', 'todo'):
        note_type = 'note'
    created = datetime.now().strftime('%d %b %Y, %I:%M %p')
    final_id = write_note(title, tags, created, content, folder, note_type=note_type)
    # normalize stored asset URLs to actual final id
    final_fp = note_file_path(final_id)
    if final_fp and os.path.exists(final_fp):
        parsed = parse_note(final_fp)
        stored = rewrite_asset_urls(final_id, parsed['content'], 'to_stored', target_note_id=final_id)
        if stored != parsed['content']:
            final_folder = final_id.split('/', 1)[0] if '/' in final_id else ''
            final_title = final_id.split('/', 1)[-1]
            write_note(final_title, parsed['tags'], parsed['created'], stored, final_folder, note_type=parsed.get('type', note_type))
    final_folder = final_id.split('/', 1)[0] if '/' in final_id else ''
    final_title = final_id.split('/', 1)[-1]
    return jsonify({'id': final_id, 'title': final_title, 'folder': final_folder, 'tags': tags, 'created': created, 'type': note_type}), 201


@app.route('/api/notes/<path:note_id>', methods=['PUT'])
def api_update_note(note_id):
    note_id = safe_note_id(unquote(note_id))
    fp = note_file_path(note_id)
    if not fp or not os.path.exists(fp):
        return jsonify({'error': 'Note not found'}), 404
    data = request.get_json() or {}
    tags = data.get('tags', []) or []
    content = data.get('content', '') or ''
    old_parsed = parse_note(fp)
    created = old_parsed['created'] or datetime.now().strftime('%d %b %Y, %I:%M %p')
    new_title = data.get('title', '').strip() or os.path.basename(note_id)
    new_folder = data.get('folder', '').strip().replace('/', '-').replace('\\', '-')
    note_type = (data.get('type') or old_parsed.get('type') or 'note').lower()
    if note_type not in ('note', 'todo'):
        note_type = 'note'
    old_folder = os.path.dirname(note_id) if '/' in note_id else ''

    folder_changed = new_folder != old_folder
    title_changed = new_title != os.path.basename(note_id)

    # normalize asset URLs to stored form for the target id
    target_id = safe_note_id(f'{new_folder}/{new_title}'.strip('/')) if (new_folder or folder_changed or title_changed) else note_id
    if not target_id:
        target_id = note_id
    content_to_store = rewrite_asset_urls(note_id, content, 'to_stored')
    # also normalize any served URLs that already reference target
    content_to_store = rewrite_asset_urls(target_id, content_to_store, 'to_stored')

    if folder_changed or title_changed:
        new_id = write_note(new_title, tags, created, content_to_store, new_folder, note_type=note_type)
        # move assets dir if present
        old_assets = note_asset_dir(note_id, create=False)
        new_assets = note_asset_dir(new_id, create=False)
        if old_assets and os.path.isdir(old_assets) and new_assets and os.path.abspath(old_assets) != os.path.abspath(new_assets):
            os.makedirs(os.path.dirname(new_assets), exist_ok=True)
            os.makedirs(new_assets, exist_ok=True)
            for name in os.listdir(old_assets):
                src = os.path.join(old_assets, name)
                dst = os.path.join(new_assets, name)
                if os.path.isfile(src):
                    if os.path.exists(dst):
                        base, ext = os.path.splitext(name)
                        dst = os.path.join(new_assets, f"{base}-{uuid.uuid4().hex[:4]}{ext}")
                    shutil.move(src, dst)
            shutil.rmtree(old_assets, ignore_errors=True)
        # remove old note file
        if os.path.exists(fp):
            os.remove(fp)
        # rewrite stored URLs inside new note to match new id (in case content referenced old id)
        new_fp = note_file_path(new_id)
        if new_fp and os.path.exists(new_fp):
            parsed_new = parse_note(new_fp)
            fixed = parsed_new['content'].replace(f'{ASSETS_DIRNAME}/{note_id}/', f'{ASSETS_DIRNAME}/{new_id}/')
            if fixed != parsed_new['content']:
                write_note(new_id.split('/', 1)[-1], parsed_new['tags'], parsed_new['created'], fixed, new_folder, note_type=parsed_new.get('type', note_type))
        return jsonify({'id': new_id, 'title': new_title, 'folder': new_folder, 'tags': tags, 'created': created, 'type': note_type})
    else:
        write_note(new_title, tags, created, content_to_store, new_folder, note_type=note_type)
        return jsonify({'id': note_id, 'title': new_title, 'folder': new_folder, 'tags': tags, 'created': created, 'type': note_type})


@app.route('/api/notes/<path:note_id>', methods=['DELETE'])
def api_delete_note(note_id):
    note_id = safe_note_id(unquote(note_id))
    fp = note_file_path(note_id)
    if not fp or not os.path.exists(fp):
        return jsonify({'error': 'Note not found'}), 404
    os.remove(fp)
    assets = note_asset_dir(note_id, create=False)
    if assets and os.path.isdir(assets):
        shutil.rmtree(assets, ignore_errors=True)
    return jsonify({'ok': True})


@app.route('/api/notes/<path:note_id>/assets', methods=['POST'])
def api_upload_note_asset(note_id):
    note_id = safe_note_id(unquote(note_id))
    fp = note_file_path(note_id)
    if not fp or not os.path.exists(fp):
        return jsonify({'error': 'Note not found'}), 404
    if 'file' not in request.files:
        return jsonify({'error': 'No file uploaded'}), 400
    f = request.files['file']
    if not f or not f.filename:
        return jsonify({'error': 'No file selected'}), 400
    original = secure_filename(f.filename)
    ext = os.path.splitext(original)[1].lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        return jsonify({'error': 'Unsupported image type'}), 400
    # size check
    f.stream.seek(0, os.SEEK_END)
    size = f.stream.tell()
    f.stream.seek(0)
    if size > MAX_IMAGE_BYTES:
        return jsonify({'error': 'Image is too large (max 10 MB)'}), 400

    ensure_assets_dir()
    d = note_asset_dir(note_id, create=True)
    if not d:
        return jsonify({'error': 'Invalid note id'}), 400

    base = os.path.splitext(original)[0].strip().lower() or 'image'
    base = re.sub(r'[^a-z0-9._-]+', '-', base).strip('-._') or 'image'
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    candidate = f'{base}-{stamp}-{uuid.uuid4().hex[:6]}{ext}'
    target = note_asset_path(note_id, candidate, create_dir=True)
    if not target:
        return jsonify({'error': 'Could not store file'}), 400
    f.save(target)

    served_url = f'/api/notes/{note_id}/assets/{os.path.basename(target)}'
    stored_url = f'{ASSETS_DIRNAME}/{note_id}/{os.path.basename(target)}'
    markdown = f'![{base}]({served_url})'
    return jsonify({
        'ok': True,
        'filename': os.path.basename(target),
        'url': served_url,
        'stored_url': stored_url,
        'markdown': markdown,
    }), 201


@app.route('/api/notes/<path:note_id>/assets/<path:filename>')
def api_get_note_asset(note_id, filename):
    note_id = safe_note_id(unquote(note_id))
    d = note_asset_dir(note_id, create=False)
    safe = secure_filename(os.path.basename(unquote(filename)))
    if not d or not safe:
        return jsonify({'error': 'Not found'}), 404
    full = os.path.join(d, safe)
    if not os.path.isfile(full):
        return jsonify({'error': 'Not found'}), 404
    return send_from_directory(d, safe)


@app.route('/api/tags')
def api_list_tags():
    notes = get_note_list()
    return jsonify(get_tag_list(notes))


@app.route('/api/tags/<path:tag_name>', methods=['DELETE'])
def api_delete_tag(tag_name):
    tag_name = unquote(tag_name)
    for fp in glob.glob(os.path.join(NOTES_DIR, '**', '*.txt'), recursive=True):
        rel = os.path.relpath(fp, NOTES_DIR)
        parts = rel.split(os.sep)
        if any(p.startswith('.') or p == ASSETS_DIRNAME for p in parts[:-1]):
            continue
        parsed = parse_note(fp)
        if tag_name not in parsed['tags']:
            continue
        parsed['tags'] = [t for t in parsed['tags'] if t != tag_name]
        folder = parts[0] if len(parts) > 1 else ''
        fname = os.path.splitext(parts[-1])[0]
        write_note(fname, parsed['tags'], parsed['created'], parsed['content'], folder, note_type=parsed.get('type', 'note'))
    return jsonify({'ok': True})


@app.route('/api/folders')
def api_list_folders():
    ensure_notes_dir()
    folders = []
    for entry in os.listdir(NOTES_DIR):
        full = os.path.join(NOTES_DIR, entry)
        if os.path.isdir(full) and not entry.startswith('.') and entry != ASSETS_DIRNAME:
            count = len([f for f in os.listdir(full) if f.endswith('.txt')])
            folders.append({'name': entry, 'count': count})
    folders.sort(key=lambda f: f['name'].lower())
    return jsonify(folders)


@app.route('/api/folders', methods=['POST'])
def api_create_folder():
    data = request.get_json()
    name = data.get('name', '').strip().replace('/', '-').replace('\\', '-')
    if not name:
        return jsonify({'error': 'Folder name is required'}), 400
    full = os.path.join(NOTES_DIR, name)
    if os.path.exists(full):
        return jsonify({'error': 'Folder already exists'}), 409
    os.makedirs(full, exist_ok=True)
    return jsonify({'name': name}), 201


@app.route('/api/folders/<path:folder_name>', methods=['DELETE'])
def api_delete_folder(folder_name):
    folder_name = unquote(folder_name).replace('/', '-').replace('\\', '-')
    full = os.path.join(NOTES_DIR, folder_name)
    if not os.path.isdir(full):
        return jsonify({'error': 'Folder not found'}), 404
    shutil.rmtree(full)
    # also remove mirrored assets for this folder
    assets = os.path.join(NOTES_DIR, ASSETS_DIRNAME, folder_name)
    if os.path.isdir(assets):
        shutil.rmtree(assets, ignore_errors=True)
    return jsonify({'ok': True})


@app.route('/api/notes/by-tag/<path:tag_name>')
def api_notes_by_tag(tag_name):
    tag_name = unquote(tag_name)
    notes = get_note_list()
    filtered = [n for n in notes if tag_name in n['tags']]
    return jsonify(filtered)


@app.route('/api/export')
def api_export():
    notes = get_note_list()
    data = []
    for n in notes:
        fp = note_file_path(n['id'])
        parsed = parse_note(fp) if fp and os.path.exists(fp) else {'content': ''}
        data.append({
            'title': n['title'],
            'folder': n.get('folder', ''),
            'tags': n['tags'],
            'created': n['created'],
            'type': parsed.get('type', n.get('type', 'note')),
            'content': parsed.get('content', ''),
            'attachments': list_note_assets(n['id']),
        })
    return jsonify(data)


@app.route('/api/check-update')
def api_check_update():
    return jsonify(check_for_update())


@app.route('/api/heartbeat')
def api_heartbeat():
    global last_heartbeat
    last_heartbeat = time.time()
    return '', 204


@app.route('/api/shutdown', methods=['POST'])
def api_shutdown():
    threading.Thread(target=lambda: (time.sleep(0.3), os._exit(0)), daemon=True).start()
    return jsonify({'ok': True})


if __name__ == '__main__':
    ensure_notes_dir()
    port = int(os.environ.get('PORT', 5000))
    try:
        import webbrowser
        try:
            webbrowser.open(f'http://127.0.0.1:{port}')
        except Exception:
            pass
    except ImportError:
        pass
    print(f'  NoteManagerPy running at http://127.0.0.1:{port}')
    print(f'  Notes directory: {NOTES_DIR}')
    app.run(host='127.0.0.1', port=port, debug=False)
