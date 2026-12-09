# Deployment

Run this from the repository root in PowerShell:

```powershell
.\scripts\deploy.ps1
```

The script stages and commits all non-ignored local changes, pushes `main`, then deploys `/home/ubuntu/adimari-project` on EC2. The remote checkout is deliberately reset to `origin/main` and cleaned of untracked, non-ignored files before dependencies are installed and the frontend is built.

It preserves ignored files such as `Backend/.env`; do not add `-x` to the remote `git clean` command.

The backend runs as the systemd service `adimari-backend.service` (`/etc/systemd/system/adimari-backend.service`), which starts it at boot and restarts it if it crashes. The script restarts that service with `sudo`, so the `ubuntu` user needs passwordless sudo. It stops before changing anything if the service is missing.

After the restart it checks that the service is active, that the process listening on the configured port is the service's own process, and that `GET /api/test` and `GET /api/project-directory` answer. The port check catches a leftover copy, for example one started by hand or by PM2, that would otherwise keep the old version running. If a check fails, the script prints the service status, what is listening on the port, and the last 50 log lines. To read the logs yourself:

```bash
sudo journalctl -u adimari-backend.service -n 100 --no-pager
```

PM2 is no longer used for this app.

It also verifies that the public `/file-sync-api/api/storage-nodes` route reaches
the protected File Sync API. An unauthenticated request must return HTTP 401;
an HTTP 200 normally means Nginx is serving the React fallback instead of
proxying File Sync. The default public host is `adimari-db.com`; override it
when necessary:

```powershell
.\scripts\deploy.ps1 -PublicHost 'your-adimari-host.example'
```

Provide a commit message when useful:

```powershell
.\scripts\deploy.ps1 -CommitMessage 'Describe the release'
```

The defaults use the existing EC2 host, `/home/ubuntu/adimari-project`, and the key at `C:\Users\tzani\OneDrive\Software Dev\WebArch\adimari-key-pair.pem`. Override them with the corresponding parameters if those locations change.

## Updating the NAS Connector

After copying a published connector release to the NAS-connected Windows PC at
`C:\staging\connector-release` (with `service`, `control-center`, and
`Install-AdimariNasConnector.ps1` inside it), run the wrapper from an elevated
PowerShell session on that PC:

```powershell
.\Update-NasConnector.ps1
```

It previews the guarded installer by default. Apply the update only after
reviewing the preview:

```powershell
.\Update-NasConnector.ps1 -Apply
```

The update preserves connector state and its existing service account. It
retains two rollback packages by default; use `-KeepPreviousPackages 1` only
when disk space requires it.
