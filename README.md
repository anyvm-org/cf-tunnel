# cf-tunnel

Create a tunnel to expose a local port to the internet, with multiple provider fallback support.

## Provider Support

| Provider | HTTP | TCP | Linux | macOS | Windows | Notes |
|---|---|---|---|---|---|---|
| `cf` (Cloudflare) | ✅ | ✅ | ✅ | ✅ | ✅ | Default first choice. TCP output is a hostname (requires `cloudflared` client to connect). |
| `localhost.run` | ✅ | ❌ | ✅ | ✅ | ✅ | SSH-based. Auto-generates SSH key if needed. |
| `pinggy` | ✅ | ✅ | ✅ | ✅ | ✅ | SSH-based (port 443). TCP output is `host:port`. |
| `serveo` | ✅ | ❌ | ✅ | ✅ | ✅ | SSH-based. |
| `localtunnel` | ✅ | ❌ | ✅ | ✅ | ✅ | Uses `npx localtunnel`. Requires `Bypass-Tunnel-Reminder` header. |

When `provider` is not specified, all providers are tried in order until one succeeds.

trycloudflare answers `429` when too many quick tunnels are requested at once (for example when one push starts many jobs together). `cf` then makes up to 5 attempts in all, with randomized delays of 10-20s, 20-30s, 40-50s and 80-90s between them, before the next provider is tried. Any other `cf` failure (no tunnel URL within 60 seconds) falls back without retrying.

## Inputs

| Input | Required | Default | Description |
|---|---|---|---|
| `protocol` | No | `tcp` | `tcp` or `http` |
| `port` | **Yes** | | Port to forward |
| `provider` | No | *(empty)* | Provider name: `cf`, `localhost.run`, `pinggy`, `serveo`, `localtunnel`. Empty = try all in order. |

## Outputs

| Output | Description |
|---|---|
| `server` | The tunnel server address (hostname or `host:port`) |

## Usage

```yml
name: Test

on: [push]

jobs:
  tunnel:
    runs-on: ubuntu-latest
    name: Create tunnel
    steps:
    - uses: actions/checkout@v6
    - name: Establish tunnel
      id: tunnel
      uses: anyvm-org/cf-tunnel@v0
      with:
        protocol: http
        port: 8080
    - name: Use tunnel
      run: echo "Tunnel URL: https://${{ steps.tunnel.outputs.server }}"
```

### Specify a provider

```yml
    - uses: anyvm-org/cf-tunnel@v0
      with:
        protocol: http
        port: 8080
        provider: pinggy
```

### TCP tunnel

```yml
    - uses: anyvm-org/cf-tunnel@v0
      with:
        protocol: tcp
        port: 22
```









