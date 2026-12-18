"""pdf_export 渲染服务纯逻辑测试（不启动 chromium）：

- sanitize_html：剥离 script 块与 on* 事件属性（纵深防御）；
- _inject_base：<head> 后注入 <base href="{font_origin}/">，root-relative
  字体 URL 因此重定向到字体源；无 <head> 时兜底置于文档开头。
- render_html_to_pdf：渲染前注册路由拦截，只放行字体源同源请求（fake page，
  不启动 chromium）——否则用户 HTML 里的绝对 URL 子资源会被服务端 Chromium
  发起请求（SSRF）。

fake page 只验证拦截器的决策，验证不了它是否真的挂在真实浏览器上并先生效；
这一层由文件末尾的真实 Chromium 集成测试覆盖（默认跳过，PDF_EXPORT_E2E=1 开启）。
"""

import asyncio
import base64
import os
from types import SimpleNamespace

import pytest

from app.services import pdf_export
from app.services.pdf_export import (
    _fetch_and_encode,
    _inline_root_relative_assets,
    _inject_base,
    sanitize_html,
)


def test_sanitize_html_strips_script_blocks():
    html = "<html><head></head><body><script>alert(1)</script><p>ok</p></body></html>"
    cleaned = sanitize_html(html)
    assert "<script" not in cleaned
    assert "alert(1)" not in cleaned
    assert "<p>ok</p>" in cleaned


def test_sanitize_html_strips_event_attrs():
    html = '<img src="x" onerror="alert(1)"><div onclick="steal()">content</div>'
    cleaned = sanitize_html(html)
    assert "onerror" not in cleaned
    assert "onclick" not in cleaned
    assert "<div>content</div>" in cleaned


def test_sanitize_html_keeps_normal_attrs():
    html = '<a href="https://example.com" rel="nofollow">link</a>'
    cleaned = sanitize_html(html)
    assert cleaned == html


def test_inject_base_after_head():
    html = "<!doctype html><html><head><meta charset=\"utf-8\"><title>R</title></head><body>x</body></html>"
    out = _inject_base(html, "http://frontend:3005")
    assert '<base href="http://frontend:3005/" />' in out
    # base 紧跟 <head> 之后（先于任何样式引用）
    assert out.index("<base") < out.index("<meta")
    assert out.index("<base") > out.index("<head>")


def test_inject_base_handles_trailing_slash_origin():
    out = _inject_base("<html><head></head><body></body></html>", "http://localhost:3005/")
    assert '<base href="http://localhost:3005/" />' in out


def test_inject_base_fallback_without_head():
    html = "<html><body>x</body></html>"
    out = _inject_base(html, "http://frontend:3005")
    assert out.startswith('<base href="http://frontend:3005/" />')


# ---------- 服务端资源内联（字体/图片 root-relative -> data: URL） ----------

@pytest.mark.asyncio
async def test_inline_replaces_root_relative_font_url(monkeypatch):
    async def fake_fetch(abs_url, netloc):
        return "data:font/ttf;base64,FAKE"

    monkeypatch.setattr(
        "app.services.pdf_export._fetch_and_encode", fake_fetch
    )
    html = (
        '<style>@font-face{src:url("/fonts/a.ttf") format("truetype")}'
        'body{background:url(/img/b.png)}</style>'
    )
    out, fallback = await _inline_root_relative_assets(html, "http://frontend:3005")
    # 字体资源（.ttf）服务端内联为 data: URL
    assert "data:font/ttf;base64,FAKE" in out
    assert "/fonts/a.ttf" not in out
    # 非字体资源（图片）不再服务端内联，保留原 url 交给 Chromium 经 <base> 加载，
    # 避免大图串行内联拖慢/撑爆渲染进程
    assert "/img/b.png" in out
    assert fallback is False


@pytest.mark.asyncio
async def test_inline_keeps_absolute_and_data_urls(monkeypatch):
    # 绝对地址 / data: / #fragment 不应被服务端拉取（防 SSRF），保持原样
    calls = []

    async def fake_fetch(abs_url, netloc):
        calls.append(abs_url)
        return "data:x"

    monkeypatch.setattr("app.services.pdf_export._fetch_and_encode", fake_fetch)
    html = (
        'src1:url(http://evil.example/x.ttf);'
        'src2:url(data:image/png;base64,ABC);'
        'src3:url(#frag)'
    )
    out, fallback = await _inline_root_relative_assets(html, "http://frontend:3005")
    assert out == html
    assert calls == []
    assert fallback is False


@pytest.mark.asyncio
async def test_inline_reports_fallback_on_fetch_failure(monkeypatch):
    async def fake_fetch_fail(abs_url, netloc):
        return None

    monkeypatch.setattr("app.services.pdf_export._fetch_and_encode", fake_fetch_fail)
    html = '<style>@font-face{src:url("/fonts/a.ttf") format("truetype")}</style>'
    out, fallback = await _inline_root_relative_assets(html, "http://frontend:3005")
    assert fallback is True
    assert "/fonts/a.ttf" in out  # 保留原 url 走 <base> 兜底


@pytest.mark.asyncio
async def test_inline_only_font_extensions(monkeypatch):
    # 只内联字体（ttf/otf/woff/woff2），非字体资源（图片/svg）保留原 url，
    # 交由 Chromium 经 <base href> 自行加载，避免大图串行内联拖慢/撑爆进程。
    fetched = []

    async def fake_fetch(abs_url, netloc):
        fetched.append(abs_url)
        return "data:font/ttf;base64,FAKE"

    monkeypatch.setattr("app.services.pdf_export._fetch_and_encode", fake_fetch)
    html = (
        'a{src:url("/fonts/x.woff2")}'        # 字体 → 应内联
        'b{background:url(/img/photo.png)}'   # 图片 → 保留
        'c{background:url(/icon/logo.svg)}'   # svg  → 保留
    )
    out, fallback = await _inline_root_relative_assets(html, "http://frontend:3005")
    assert fetched == ["http://frontend:3005/fonts/x.woff2"]
    assert "data:font/ttf;base64,FAKE" in out
    assert "/img/photo.png" in out
    assert "/icon/logo.svg" in out
    assert fallback is False


@pytest.mark.asyncio
async def test_fetch_and_encode_rejects_cross_host():
    # 同源校验：host 不符直接拒绝，不发起网络请求
    assert await _fetch_and_encode("http://other-host/fonts/x.ttf", "frontend:3005") is None
    assert await _fetch_and_encode("https://frontend:9999/fonts/x.ttf", "frontend:3005") is None


@pytest.mark.asyncio
async def test_fetch_and_encode_rejects_non_http():
    assert await _fetch_and_encode("ftp://frontend:3005/x", "frontend:3005") is None
    assert await _fetch_and_encode("//frontend:3005/x", "frontend:3005") is None


# ---------- 渲染期网络封锁（S1：浏览器兜底路径的 SSRF 防护） ----------
#
# 服务端 httpx 内联有同源校验，但 HTML 中「绝对 URL」的子资源由 Chromium 经
# <base href> 兜底加载——若渲染前不注册路由拦截，用户可在导出 HTML 里夹带
# <img src="http://<内网地址>/..."> 让服务器容器替他发起请求（盲 SSRF）。
# 以下用 fake page 记录放行/拦截决策，不启动真实 chromium。


class _FakeRoute:
    def __init__(self, url: str, log: list):
        self.request = SimpleNamespace(url=url)
        self._log = log

    async def continue_(self):
        self._log.append(("continue", self.request.url))

    async def abort(self):
        self._log.append(("abort", self.request.url))


class _FakePage:
    def __init__(self, log: list, subresource_urls: list[str]):
        self._log = log
        self._subresource_urls = subresource_urls
        self.route_pattern: str | None = None
        self.route_handler = None

    async def route(self, pattern: str, handler) -> None:
        self.route_pattern = pattern
        self.route_handler = handler

    async def set_content(self, html: str, **kwargs) -> None:
        assert self.route_handler is not None, (
            "渲染前未注册路由拦截：Chromium 可自由请求 HTML 中的任意绝对 URL"
        )
        # 模拟浏览器解析 HTML 后对子资源逐个发起请求（每个请求都过一次路由处理器）
        for url in self._subresource_urls:
            await self.route_handler(_FakeRoute(url, self._log))

    async def wait_for_load_state(self, state: str, timeout=None) -> None:
        return None

    async def pdf(self, **kwargs) -> bytes:
        return b"%PDF-1.4 fake"


class _FakeContext:
    def __init__(self, page: _FakePage):
        self._page = page

    async def new_page(self) -> _FakePage:
        return self._page

    async def close(self) -> None:
        return None


class _FakeBrowser:
    def __init__(self, page: _FakePage):
        self._page = page

    def is_connected(self) -> bool:
        return True

    async def new_context(self, **kwargs) -> _FakeContext:
        return _FakeContext(self._page)


async def _render_and_collect(monkeypatch, subresource_urls: list[str]) -> list:
    """用 fake 浏览器渲染，返回路由处理器的 (动作, URL) 决策日志。"""
    log: list = []
    page = _FakePage(log, subresource_urls)
    monkeypatch.setattr(pdf_export, "_browser", _FakeBrowser(page))
    result = await pdf_export.render_html_to_pdf(
        "<html><head></head><body><p>x</p></body></html>",
        "http://frontend:3005",
    )
    assert result.pdf.startswith(b"%PDF")
    return log


@pytest.mark.asyncio
async def test_render_blocks_cross_origin_subresources(monkeypatch):
    log = await _render_and_collect(
        monkeypatch,
        [
            "http://frontend:3005/uploads/photo.png",  # 字体源同源 → 放行
            "data:font/ttf;base64,FAKE",  # 内联字体（data: 不发网络请求）→ 放行
            "http://169.254.169.254/latest/meta-data/",  # 云元数据 → 拦截
            "http://backend:8005/admin/stats",  # 内网服务 → 拦截
            "file:///etc/passwd",  # 本地文件 → 拦截
            "https://evil.example/track.png",  # 外网 → 拦截
        ],
    )
    assert ("continue", "http://frontend:3005/uploads/photo.png") in log
    assert ("continue", "data:font/ttf;base64,FAKE") in log
    for blocked in (
        "http://169.254.169.254/latest/meta-data/",
        "http://backend:8005/admin/stats",
        "file:///etc/passwd",
        "https://evil.example/track.png",
    ):
        assert ("abort", blocked) in log
    assert not any(action == "continue" and "evil" in url for action, url in log)


@pytest.mark.asyncio
async def test_render_same_origin_check_is_exact_host(monkeypatch):
    # host 必须精确相等：前缀伪造（frontend:3005.evil.com）与协议相对写法都不能绕过
    log = await _render_and_collect(
        monkeypatch,
        ["http://frontend:3005.evil.com/x.png", "http://frontend:30050/x.png"],
    )
    assert log == [
        ("abort", "http://frontend:3005.evil.com/x.png"),
        ("abort", "http://frontend:30050/x.png"),
    ]


# ---------- 真实 Chromium 集成测试（默认跳过，显式开启） ----------
#
# fake page 只能证明「拦截器对给定 URL 做出正确决策」，证明不了「拦截器确实挂在
# 真实浏览器上、且在子资源发起请求之前生效」——后者一旦失效（例如注册时机晚于
# set_content、或 pattern 写错），fake 测试依然全绿。本测试起两个本地 HTTP 服务
# （端口不同即不同源），用真实 Chromium 渲染并统计两个服务各自被请求的次数。
#
# 运行方式（需本机已安装 playwright chromium）：
#   PDF_EXPORT_E2E=1 uv run pytest tests/test_pdf_export_service.py -k real_chromium

_PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
)

_real_chromium = pytest.mark.skipif(
    os.environ.get("PDF_EXPORT_E2E") != "1",
    reason="真实 Chromium 测试需显式开启：PDF_EXPORT_E2E=1",
)


async def _serve_png(hits: dict, key: str):
    """起一个只返回 1x1 PNG 的本地 HTTP 服务，并把每次请求记到 hits[key]。"""

    async def handle(reader, writer):
        try:
            # 读完请求头（到空行为止）再应答，避免客户端把提前关闭当成加载失败
            while True:
                line = await reader.readline()
                if line in (b"\r\n", b"\n", b""):
                    break
            hits[key] += 1
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: %d\r\n"
                b"Connection: close\r\n\r\n%s" % (len(_PNG_1X1), _PNG_1X1)
            )
            await writer.drain()
        finally:
            writer.close()

    return await asyncio.start_server(handle, "127.0.0.1", 0)


@_real_chromium
@pytest.mark.asyncio
async def test_render_blocks_cross_origin_with_real_chromium():
    hits = {"same": 0, "cross": 0}
    same = await _serve_png(hits, "same")
    cross = await _serve_png(hits, "cross")
    same_origin = f"http://127.0.0.1:{same.sockets[0].getsockname()[1]}"
    cross_origin = f"http://127.0.0.1:{cross.sockets[0].getsockname()[1]}"

    html = (
        "<html><head></head><body><p>resume</p>"
        # 字体源同源图片：正常业务路径，必须仍然加载
        f'<img src="{same_origin}/uploads/photo.png">'
        # 跨源图片：模拟用户在导出 HTML 里夹带内网/外网地址
        f'<img src="{cross_origin}/internal-portrait.png">'
        "</body></html>"
    )
    try:
        result = await pdf_export.render_html_to_pdf(html, same_origin)
    finally:
        await pdf_export.shutdown_renderer()
        same.close()
        cross.close()
        await same.wait_closed()
        await cross.wait_closed()

    assert result.pdf.startswith(b"%PDF")
    assert result.font_fallback_used is False
    assert hits["cross"] == 0, "跨源地址被服务端 Chromium 请求了（SSRF 防护失效）"
    assert hits["same"] >= 1, "同源图片被误拦，正常导出会缺图"

