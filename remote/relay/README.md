# pi-relay

Pi Studio 远程控制 V1 零信任盲转发中继服务（Go 单二进制，仅监听回环地址 `127.0.0.1:8787`，由 Caddy 提供 TLS 443 与 `X-Forwarded-For` 覆盖）。

## 构建与测试

```sh
cd remote/relay
go test -race ./...
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o pi-relay .
```

## 部署文件

- [deploy/Caddyfile](deploy/Caddyfile)：443 TLS 终结、`/v1/*` 反代、`header_up X-Forwarded-For {remote_host}` 与去 IP 访问日志
- [deploy/pi-relay.service](deploy/pi-relay.service)：`systemd` 服务单元
