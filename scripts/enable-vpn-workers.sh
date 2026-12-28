#!/usr/bin/env bash
# One-time update of root-owned service helpers, independent of app restarts.
set -Eeuo pipefail
umask 077
[[ $(id -u) == 0 ]] || { echo 'A VPS administrator must install the worker helpers.' >&2; exit 1; }
src=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/vpn" && pwd)
lib=/usr/local/libexec/donut-vpn
cfg=/etc/donut-vpn
[[ -d $cfg && -d $lib && -f /etc/systemd/system/dmvpn-worker@.service ]] || { echo 'Existing isolated worker installation required.' >&2; exit 1; }
files=(prepare.py namespace.sh check-namespace.sh admin.py)
for f in "${files[@]}"; do
 [[ -f $lib/$f && -f $src/$f && ! -L $lib/$f && ! -L $src/$f ]] || exit 1
 if [[ $f == *.sh ]]; then bash -n "$src/$f"; else python3 -I -c 'import sys; compile(open(sys.argv[1],"rb").read(), sys.argv[1], "exec")' "$src/$f"; fi
done
exec 9>>/run/donut-vpn-admin.lock
flock -w 25 9 || { echo 'VPN administration busy. Retry shortly.'; exit 1; }
if [[ -f $cfg/worker-count ]]; then
 count=$(cat "$cfg/worker-count")
 [[ $count =~ ^([5-9]|[12][0-9]|3[0-2])$ ]] || exit 1
fi
backup=$(mktemp -d /var/backups/donut-workers-XXXXXX)
for f in "${files[@]}"; do cp -a "$lib/$f" "$backup/"; done
restore_helpers(){
 trap - ERR
 for f in "${files[@]}"; do cp -a "$backup/$f" "$lib/$f"; done
 echo "Update failed. Original helpers restored from $backup." >&2
 exit 1
}
trap restore_helpers ERR
for f in "${files[@]}"; do
 install -o root -g root -m 0755 "$src/$f" "$lib/.$f.new"
 mv -fT -- "$lib/.$f.new" "$lib/$f"
done
if [[ ! -e $cfg/worker-count ]]; then
 printf '5\n' > "$cfg/.worker-count.new"
 chmod 0644 "$cfg/.worker-count.new"
 mv -fT -- "$cfg/.worker-count.new" "$cfg/worker-count"
fi
trap - ERR
printf 'Expanded workers enabled. Backup in %s. No tunnels restarted.\n' "$backup"
