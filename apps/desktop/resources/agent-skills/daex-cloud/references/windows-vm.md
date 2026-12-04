# A Windows VM on a DAEX Cloud computer

Use this to test a Windows build (a desktop app, an installer, a PowerShell
script) when the person has no Windows machine online. It is a recipe, not a
DAEX feature: the open-source `dockurr/windows` image runs Windows in QEMU/KVM
inside Docker on the lane's cloud computer. DAEX does not include Windows.

**The person buys no Windows.** The recipe installs Microsoft's evaluation
version (`VERSION=11e`, Windows 11 Enterprise): free for 90 days, with no
product key. It is for testing, and the person is responsible for Microsoft's
terms. The only cost is the credits the computer uses while it is awake.

## Offer it, then ask first

Offer a Windows VM when Windows testing would help and no Windows machine of the
person's is online (`daex machines list`). Never start one on your own: it
takes a lot of disk, time and credits. Ask in one short message that says all
three, and start only after the person says yes:

- **Cost.** It needs a full computer (Large or X-Large), which uses credits
  while it is awake. Read the rate (`sizes[].hoursRate`) and the credits left
  from `daex cloud status --json`, and say them as time ("your 30 credits are
  about 12 hours on a Large").
- **Licence.** Say "Microsoft's free 90-day trial, nothing to buy", and that
  its terms are the person's responsibility. The image downloads Windows from
  Microsoft; neither DAEX nor the image includes a licence. The trial expires
  after 90 days; other versions run unactivated and need the person's own
  licence. Never enter, look for or ask for a product key.
- **Time and disk.** The first install takes about 25 minutes and up to 21 GB
  of disk (13 GB once it is done). Later starts boot in about two minutes.

The person's yes also covers what this recipe changes outside the repository:
`~/windows-vm` and Docker. A DAEX Cloud computer is the lane's own, and newer
DAEX builds tell agents so. If your instructions still say to change things
only inside the worktree, the person's yes in your chat is what lets you go on;
without it, stop and ask.

## 1. A full computer

On the cloud computer:

```bash
uname -m                 # x86_64 (Windows on Arm is not possible here)
ls -l /dev/kvm           # must exist
docker info --format '{{.ServerVersion}}'
```

If `/dev/kvm` or Docker is missing, this is a standard computer (Small or
Medium). Do as for Android (end of SKILL.md): push the branch, start a lane
with `--size large` (`xlarge` gives Windows more memory and disk), and start a
chat there. Never `daex cloud create`.

Do the VM work from a chat **on that computer**. From another machine, start a
chat there (`daex chat create --machine <computer> --lane <lane id> ...`) and
give it this recipe. If you drive the computer from your own machine (`daex
shell start --machine`, `daex devices use screen@...`), you get a second copy
of the code there and a second screen, and you cannot show that screen to the
person.

## 2. Grow the disk first, before Windows starts

Every cloud computer starts with a 4 GB disk (more if the repository's setup
grew it before). Windows needs at least 32 GB free. The disk image peaks at
about 21 GB during the install and settles at about 13 GB.

- Grow it to the size's maximum once, now:
  `daex cloud resize --disk 48 --reason "Windows test VM"` on a Large, or
  `--disk 100` on an X-Large. The disk grows in 4 GB steps from 4 GB, so 48 is
  the most a Large holds (50 is refused on older DAEX builds). The answer gives
  the real size, or the maximum if that has changed.
- The grow restarts the computer and cuts your turn. DAEX continues the chat
  afterwards. Never grow while Windows runs: to Windows, the restart is a
  power cut.
- Later, DAEX grows the disk by itself when it is about 85% full and idle. That
  restart stops Windows too. At the size's maximum nothing grows, and DAEX
  stops agent turns once the disk is full. Watch `df -h ~` and
  `du -sh ~/windows-vm`, and stop well before the disk is full.

## 3. Keep every VM file outside the repository

Put everything in `~/windows-vm`, never in the lane's worktree. Before every
sleep, DAEX backs up the lane's uncommitted and untracked non-ignored work
(up to 50 MB per lane; idle cleanup relies on that backup). A disk image of
13 GB or more would break the backup, and a password file would be captured in
it or in a commit.

```bash
mkdir -p ~/windows-vm/storage ~/windows-vm/shared ~/windows-vm/oem
cd ~/windows-vm
[ -f credentials.env ] || ( umask 077
  pw=$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20)
  printf 'USERNAME=lab\nPASSWORD=%s\n' "$pw" > credentials.env )
```

Never keep the image's default user (`Docker` / `admin`), and never print the
password in the chat. Windows signs in by itself. The person reads the file
only if Windows asks for the password.

The password is made once and kept. Windows was installed with it, and a
container that already exists starts with the settings it was made with.
Never write a new one over it. If `credentials.env` is gone while
`~/windows-vm/storage` holds an installed Windows, don't make a new one: tell
the person that the saved password was lost, and that only a reinstall
(`docker rm -f windows-vm`, then empty `storage`) sets a new one.

## 4. The start script

Pin the image, so that a later re-run gets the same one:

```bash
docker pull dockurr/windows
docker inspect --format '{{index .RepoDigests 0}}' dockurr/windows   # dockurr/windows@sha256:...
```

Save this as `~/windows-vm/start.sh`, with that digest in place of `IMAGE`. It
is safe to run again: it starts the container that already exists, or makes a
new one on the same disk.

```bash
#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
name=windows-vm
if docker container inspect "$name" >/dev/null 2>&1; then
  exec docker start "$name"
fi
exec docker run -d --name "$name" --stop-timeout 120 \
  --device=/dev/kvm --device=/dev/net/tun --cap-add NET_ADMIN \
  -p 127.0.0.1:18006:8006 \
  --env-file "$PWD/credentials.env" \
  -e VERSION=11e -e RAM_SIZE=4G -e CPU_CORES=3 -e DISK_SIZE=64G -e ALLOCATE=N \
  -v "$PWD/storage:/storage" -v "$PWD/shared:/shared" -v "$PWD/oem:/oem:ro" \
  IMAGE
```

Why each setting:

- `127.0.0.1:` only. Never publish the viewer on every address or through a
  DAEX public port: anyone who reaches it controls Windows. There is no RDP
  port.
- `RAM_SIZE`: at most half the computer's memory (4G on a Large with 8 GB, 8G
  on an X-Large with 16 GB). The computer has no swap, so when memory runs out
  DAEX kills the biggest user process and Linux OOM-kills QEMU. Windows then
  stops at once, and `docker ps -a` shows the container as `Exited`.
- `CPU_CORES=3` of the 4 leaves one core for DAEX and you.
- `DISK_SIZE=64G` is the size Windows sees. With `ALLOCATE=N` the image file is
  sparse and grows only as Windows writes, so what is really used must fit in
  the computer's free space (section 2).
- `--stop-timeout 120` gives Windows two minutes to shut down cleanly.
- No `--restart` policy: Windows starts when you start it, not after every
  wake.

## 5. Install, and keep the computer awake

```bash
bash ~/windows-vm/start.sh
docker logs windows-vm 2>&1 | tail -3   # the download, then "Windows started successfully"
```

- "Windows started successfully" means the **installer** booted, not that
  Windows is ready. Setup then runs inside the VM for about 20 more minutes and
  restarts Windows a few times. Windows is ready when the screen (section 6)
  shows the desktop with the taskbar. Start the screen early and check it every
  few minutes with `daex screen screenshot --text`.
- The VM does not count as work. The computer sleeps 3 minutes after the last
  DAEX activity: a chat turn, a terminal command that printed something in the
  last hour, or someone watching a tool. Stay in your turn until the desktop
  shows (for example, a loop that prints `docker stats --no-stream` every
  minute). Otherwise the install pauses until the next wake.
- Docker warns that the 64 GB disk is bigger than the free space. That is
  expected: the image is sparse, and the install needs about 21 GB.
- The download fails, or Microsoft refuses it: tell the person. Do not work
  around Microsoft's download protection. If they give you an ISO, put it at
  `~/windows-vm/win.iso`, `docker rm windows-vm`, and add
  `-v "$PWD/win.iso:/custom.iso:ro"` to the script (`VERSION` is then
  ignored).

## 6. See it and drive it

From the chat on the cloud computer:

```bash
daex screen start --text
daex screen open "http://127.0.0.1:18006/?autoconnect=true&resize=scale&shared=true" --text
daex screen show --text
```

- `show` targets your own chat. `held` means the person is looking at another
  chat: tell them to open this one.
- `daex screen` clicks and typing go into Windows through the viewer
  (daex-computer-use). For proof, use `daex screen proof --caption "<what>"`.
- DAEX cannot reach inside the apps in Windows: a WebView2 or Electron app
  there has no debugger port DAEX can read. Prove with screenshots, and say
  that no DOM-level check was done.

## 7. Get builds in and results out

- `~/windows-vm/shared` is the network folder `\\20.20.20.1\Data` in Windows.
  Copy a build there, and have Windows write its logs there. Open it by that
  address (File Explorer's address bar, or `net use Z: \\20.20.20.1\Data`).
  The `Shared` shortcut on the desktop and `\\host.lan\Data` show an empty
  folder: the image's file server refuses the name `host.lan`.
- From another machine, `daex files push --machine <computer> <file> <path>`
  puts the file in **your chat's own copy of the code** on that computer, not
  in the lane's folder. On the computer, find it with
  `find ~ -path '*remote-work*' -name '<file name>'`, then copy it into
  `~/windows-vm/shared`. To prove which build you tested, compare its
  `sha256sum` with the sha256 that `files push` printed.
- `~/windows-vm/oem/install.bat` runs once, at the end of the first automatic
  install (it is copied to `C:\OEM`). Use it for one-time setup, such as
  installing a runtime.

## 8. Stop, wake, clean up

- **Done for now:** `docker stop windows-vm` (a clean shutdown, up to two
  minutes), then `daex screen stop --text`. The computer then sleeps by
  itself. While a person watches the screen, it stays awake and uses credits.
- **Windows left running:** Windows busy for hours with no chat turn (updates,
  indexing) appears as sustained CPU in the owner's daily report. Stop it when
  you are not testing.
- **After a wake:** run `docker ps -a`. A sleep usually keeps memory, so
  Windows may still be running. If the container has stopped, run
  `start.sh`. If it is gone (a computer update recreates the container but
  keeps the home folder), `start.sh` makes it again from the same disk, with no
  reinstall.
- **What deletes the Windows disk:** freeing or deleting the lane, the idle
  cleanup deleting an unused computer (on Free after 3 days unused), or
  `rm -rf ~/windows-vm`. A reinstall takes about 25 minutes, so there is nothing
  to back up. Never commit or upload the disk image.
- **Remove it all:** `docker rm -f windows-vm && rm -rf ~/windows-vm`.

## Good to know

- Sites that Windows or the computer signs in to see the cloud computer's
  address, so the person may get a "new sign-in" alert. `curl -s
  https://api.ipify.org` on the computer shows the address, so they can match
  it to the alert.
