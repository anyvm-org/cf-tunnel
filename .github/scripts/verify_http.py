"""Check that https://<server>/ answers with the expected marker text.

Usage: python3 verify_http.py <server> <marker>

A fresh tunnel host can fail to resolve on the runner for a while: the
runner's resolver may have cached "no such host" from a lookup made before
the tunnel's DNS record existed (seen on macOS runners with trycloudflare).
When the system lookup fails, ask public resolvers directly with dig, if
it is installed, and connect to that address with the real host name for
TLS and HTTP.
"""
import http.client
import re
import shutil
import socket
import ssl
import subprocess
import sys
import time
from urllib.parse import urlparse

ATTEMPTS = 12
PAUSE = 5
PUBLIC_RESOLVERS = ("1.1.1.1", "8.8.8.8")


def host_of(server):
    server = server.strip()
    parsed = urlparse(server if "://" in server else "https://" + server)
    return (parsed.hostname or server).strip()


def public_lookup(host):
    """IPv4 address of host from a public resolver, or None."""
    if not shutil.which("dig"):
        return None
    for resolver in PUBLIC_RESOLVERS:
        try:
            out = subprocess.run(["dig", "+short", "A", host, "@" + resolver],
                                 capture_output=True, text=True, timeout=15).stdout
        except Exception as e:
            print("dig @%s failed: %s" % (resolver, e))
            continue
        for line in out.splitlines():
            line = line.strip()
            if re.match(r"^\d{1,3}(\.\d{1,3}){3}$", line):
                return line
    return None


def fetch(host, ip, ctx):
    """GET https://host/, connecting to ip when given."""
    conn = http.client.HTTPSConnection(host, 443, timeout=30, context=ctx)
    try:
        if ip:
            raw = socket.create_connection((ip, 443), timeout=30)
            conn.sock = ctx.wrap_socket(raw, server_hostname=host)
        # localtunnel needs this header; the other providers ignore it
        conn.request("GET", "/", headers={"Bypass-Tunnel-Reminder": "true"})
        return conn.getresponse().read().decode(errors="replace")
    finally:
        conn.close()


def main():
    if len(sys.argv) != 3:
        print("usage: verify_http.py <server> <marker>")
        return 2
    host = host_of(sys.argv[1])
    marker = sys.argv[2]
    if not host:
        print("no server given")
        return 1
    ctx = ssl.create_default_context()
    print("Testing tunnel: https://%s" % host)
    for attempt in range(1, ATTEMPTS + 1):
        ip = None
        try:
            try:
                socket.getaddrinfo(host, 443)
            except socket.gaierror as e:
                ip = public_lookup(host)
                if not ip:
                    raise
                print("Attempt %d: system lookup failed (%s), using %s from a public resolver" % (attempt, e, ip))
            resp = fetch(host, ip, ctx)
            print("Attempt %d response: %s" % (attempt, resp[:200]))
            if marker in resp:
                print("Tunnel verification PASSED")
                return 0
        except Exception as e:
            print("Attempt %d failed: %s" % (attempt, e))
        sys.stdout.flush()
        time.sleep(PAUSE)
    print("Tunnel verification FAILED")
    return 1


if __name__ == "__main__":
    sys.exit(main())
