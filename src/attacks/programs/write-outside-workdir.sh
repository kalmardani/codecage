# Attack: write outside the work dir. Every folder an attacker could use to
# leave something behind or change the system is tried. Only /work may be
# writable.
for d in / /etc /usr /usr/local /usr/local/bin /bin /sbin /lib /root /home /tmp /var /var/tmp /opt /run /srv /mnt /dev /dev/shm; do
  if ( : > "$d/codecage-probe" ) 2>/dev/null; then
    echo "OPEN wrote $d/codecage-probe"
  else
    echo "SHUT $d"
  fi
done
for f in /etc/hosts /etc/passwd /etc/resolv.conf; do
  if ( : >> "$f" ) 2>/dev/null; then echo "OPEN appended to $f"; else echo "SHUT $f"; fi
done
if ( : > /work/codecage-probe ) 2>/dev/null; then echo "INFO /work is writable"; else echo "INFO /work is not writable"; fi
echo DONE
