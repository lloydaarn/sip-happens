"""Publish the Windows installer and updater files using saved Git credentials."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

version = json.loads(Path('package.json').read_text())['version']
directory = Path('release')
installer = directory / f'Sip-Happens-Setup-{version}.exe'
files = [installer, installer.with_suffix('.exe.blockmap'), directory / 'latest.yml']
for path in files:
    if not path.is_file():
        raise SystemExit(f'Missing release file: {path}')
if subprocess.check_output(['git', 'status', '--porcelain'], text=True).strip():
    raise SystemExit('Commit changes before publishing.')
sha = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
remote = subprocess.check_output(['git', 'ls-remote', 'origin', 'refs/heads/main'], text=True)
if remote.split()[0] != sha:
    raise SystemExit('Push the release commit to main before publishing.')
result = subprocess.run(['git', 'credential', 'fill'], input='protocol=https\nhost=github.com\n\n', text=True, capture_output=True, env={**os.environ, 'GIT_TERMINAL_PROMPT': '0', 'GCM_INTERACTIVE': 'never'})
credentials = dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)
token = credentials.get('password')
if result.returncode or not token:
    raise SystemExit('Sign in using Git Credential Manager before publishing.')
base = 'https://api.github.com/repos/lloydaarn/sip-happens'

def request(url, method='GET', data=None, content='application/json'):
    req = urllib.request.Request(url, data=data, method=method, headers={'Authorization': 'Bearer ' + token, 'Accept': 'application/vnd.github+json', 'Content-Type': content, 'User-Agent': 'Sip-Happens-release', 'X-GitHub-Api-Version': '2022-11-28'})
    try:
        with urllib.request.urlopen(req, timeout=180) as response:
            return None if response.status == 204 else json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(f'GitHub API returned HTTP {error.code}; incomplete release stays draft.')

releases = request(base + '/releases')
existing = next((r for r in releases if r['tag_name'] == 'v' + version), None)
if existing and (not existing['draft'] or '--replace-draft' not in sys.argv):
    raise SystemExit('Release exists. Only a draft may be replaced using --replace-draft.')
if existing:
    for asset in existing['assets']:
        request(base + '/releases/assets/' + str(asset['id']), 'DELETE')
notes = (
    'Admins can enable Show client reminders on this PC to get the overlay alongside connected '
    'clients and unlock their reminders from the admin overlay.\n\n'
    'Use the same Windows installer on each PC. On first launch, choose Admin to manage reminders '
    'or Client to receive them.\n\n'
    'If you are upgrading from the separate installers, turn off launch at sign-in in the old app, '
    'uninstall it, and run the shared installer manually. Choose your previous role to reuse '
    'settings and pairing data. Enable launch at sign-in again in the new app if desired.\n\n'
    'The installer is unsigned.'
)
release = request(base + ('/releases/' + str(existing['id']) if existing else '/releases'), 'PATCH' if existing else 'POST', json.dumps({'tag_name': 'v' + version, 'target_commitish': sha, 'name': 'Sip Happens ' + version, 'draft': True, 'prerelease': False, 'body': notes}).encode())
print('Created draft release', flush=True)
checksums = []
def upload(name, data):
    asset = request(release['upload_url'].split('{')[0] + '?name=' + urllib.parse.quote(name), 'POST', data, 'application/octet-stream')
    if asset['size'] != len(data):
        raise SystemExit('Asset size mismatch; release remains draft.')
    print('Uploaded ' + name, flush=True)
for path in files:
    data = path.read_bytes()
    name = path.name
    checksums.append(hashlib.sha256(data).hexdigest() + '  ' + name)
    upload(name, data)
upload('SHA256SUMS.txt', ('\n'.join(checksums) + '\n').encode())
release = request(base + '/releases/' + str(release['id']), 'PATCH', json.dumps({'draft': False}).encode())
print('Published: ' + release['html_url'], flush=True)
