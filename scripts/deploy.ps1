[CmdletBinding()]
param(
    [Alias('m')]
    [string]$CommitMessage = "Deploy $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')",
    [string]$Branch = 'main',
    [string]$RemoteHost = 'ec2-54-76-118-84.eu-west-1.compute.amazonaws.com',
    [string]$RemoteUser = 'ubuntu',
    [string]$RemoteDirectory = '/home/ubuntu/adimari-project',
    [string]$KeyPath = 'C:\Users\tzani\OneDrive\Software Dev\WebArch\adimari-key-pair.pem',
    [string]$PublicHost = 'adimari-db.com'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Invoke-NativeCommand {
    param(
        [Parameter(Mandatory)]
        [string]$Command,

        [Parameter(ValueFromRemainingArguments)]
        [string[]]$Arguments
    )

    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $Command $($Arguments -join ' ')"
    }
}

function ConvertTo-BashSingleQuoted {
    param([Parameter(Mandatory)][string]$Value)

    if ($Value.Contains("'")) {
        throw 'Single quotes are not supported in remote deployment parameter values.'
    }

    return "'$Value'"
}

if ($Branch -notmatch '^[A-Za-z0-9._/-]+$') {
    throw 'Branch may contain only letters, numbers, periods, underscores, slashes, and hyphens.'
}

if ($PublicHost -notmatch '^[A-Za-z0-9.-]+$') {
    throw 'PublicHost must be a hostname without a scheme, path, or port.'
}

if (-not (Test-Path -LiteralPath $KeyPath -PathType Leaf)) {
    throw "SSH key not found: $KeyPath"
}

$sshCommand = Get-Command ssh.exe -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1

$sshCandidates = @(
    @(
        if ($sshCommand) { $sshCommand.Path }
        (Join-Path $env:WINDIR 'System32\OpenSSH\ssh.exe'),
        (Join-Path $env:ProgramFiles 'Git\usr\bin\ssh.exe')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) }
)

if ($sshCandidates.Count -eq 0) {
    throw 'OpenSSH client was not found. Install the Windows OpenSSH Client optional feature, then rerun this script.'
}

$sshExecutable = $sshCandidates[0]

Write-Host "Committing local changes on '$Branch'..."
Invoke-NativeCommand git add --all

& git diff --cached --quiet
if ($LASTEXITCODE -eq 1) {
    Invoke-NativeCommand git commit -m $CommitMessage
}
elseif ($LASTEXITCODE -ne 0) {
    throw 'Unable to determine whether there are staged changes.'
}
else {
    Write-Host 'No local changes to commit.'
}

Write-Host "Pushing '$Branch' to origin..."
Invoke-NativeCommand git push origin $Branch

$quotedRemoteDirectory = ConvertTo-BashSingleQuoted $RemoteDirectory
$quotedBranch = ConvertTo-BashSingleQuoted $Branch
$quotedPublicHost = ConvertTo-BashSingleQuoted $PublicHost

$remoteScript = @'
set -euo pipefail

DEPLOY_DIR={0}
BRANCH={1}
PUBLIC_HOST={2}
SERVICE=adimari-backend.service

# Bash reads this whole group before running it, so no command below can
# consume the rest of the script from standard input.
{{

# --- Preflight: the backend runs as a systemd service, restarted with sudo.
if ! systemctl cat "$SERVICE" >/dev/null 2>&1; then
    echo "The systemd service $SERVICE was not found. Install it before deploying." >&2
    exit 1
fi
if ! sudo -n true 2>/dev/null; then
    echo "$(id -un) needs passwordless sudo to restart $SERVICE." >&2
    exit 1
fi

# --- Update the checkout and build.
cd "$DEPLOY_DIR"
git fetch --prune origin
git show-ref --verify --quiet "refs/remotes/origin/$BRANCH"
git reset --hard "origin/$BRANCH"
git clean -fd

npm ci --omit=dev --prefix Backend
npm ci --prefix front-end
npm run build --prefix front-end

# --- Restart the backend.
sudo -n systemctl restart "$SERVICE"

# --- Health check.
port="$(sed -n 's/^PORT=//p' Backend/.env | tail -n 1)"
port="${{port:-5001}}"

for attempt in {{1..20}}; do
    # The port must belong to the restarted service, not to a leftover copy
    # (for example one started by hand or by PM2) that still answers requests.
    main_pid="$(systemctl show "$SERVICE" -p MainPID --value)"
    listeners="$(sudo -n ss -Hltnp "sport = :$port" 2>/dev/null || true)"
    if systemctl is-active --quiet "$SERVICE" &&
        [[ "$listeners" == *"pid=$main_pid,"* ]] &&
        curl --fail --silent --show-error "http://127.0.0.1:$port/api/test" >/dev/null &&
        project_content_type="$(curl --fail --silent --show-error --output /dev/null \
            --write-out '%{{content_type}}' "http://127.0.0.1:$port/api/project-directory")" &&
        [[ "$project_content_type" == application/json* ]]; then
        # The public NAS explorer uses the same-origin File Sync proxy. A
        # missing Nginx location falls through to the React SPA (HTTP 200),
        # while the protected File Sync API correctly responds with HTTP 401.
        if proxy_status="$(curl --silent --show-error --output /dev/null \
            --write-out '%{{http_code}}' \
            --resolve "$PUBLIC_HOST:443:127.0.0.1" \
            --max-time 15 \
            "https://$PUBLIC_HOST/file-sync-api/api/storage-nodes")"; then
            :
        else
            echo "The File Sync proxy check could not reach https://$PUBLIC_HOST/file-sync-api/." >&2
            exit 1
        fi

        if [ "$proxy_status" != '401' ]; then
            echo "File Sync proxy check returned HTTP $proxy_status; expected 401 from the protected File Sync API." >&2
            echo "Install/reload the /file-sync-api/ Nginx proxy before deploying the explorer." >&2
            exit 1
        fi

        echo "Deployment complete: $SERVICE (PID $main_pid) is responding on port $port and the File Sync proxy is active."
        exit 0
    fi
    sleep 1
done

echo "The backend did not become healthy." >&2
systemctl status "$SERVICE" --no-pager --lines=0 >&2 || true
echo "Listening on port $port:" >&2
sudo -n ss -Hltnp "sport = :$port" >&2 || true
echo 'Recent service logs:' >&2
sudo -n journalctl -u "$SERVICE" -n 50 --no-pager -o cat >&2 || true
exit 1
}} </dev/null
'@ -f $quotedRemoteDirectory, $quotedBranch, $quotedPublicHost

# Send an explicit BOM-free, LF-only UTF-8 payload. Piping a here-string
# directly into ssh on Windows can prepend a UTF-8 BOM; CRLF also makes Bash
# parse `pipefail\r` as an invalid shell option.
$remoteScript = $remoteScript -replace "`r`n", "`n"
$remotePayload = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($remoteScript))
$remoteCommand = "printf %s '$remotePayload' | base64 --decode | bash"

Write-Host "Deploying to $RemoteUser@$RemoteHost..."
& $sshExecutable -i $KeyPath -o BatchMode=yes "$RemoteUser@$RemoteHost" $remoteCommand
if ($LASTEXITCODE -ne 0) {
    throw "Remote deployment failed with exit code $LASTEXITCODE."
}

Write-Host 'Deployment finished successfully.'
