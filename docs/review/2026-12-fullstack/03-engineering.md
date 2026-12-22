# 03 · 工程设施（凭据卫生、Docker、CI、测试、nginx、依赖）

> 全栈只读评审 · 2026-12-16 · 分支 `feat/v2-agent-mvp`（含未提交工作区变更）
> 评审范围：仓库根、Dockerfile、docker-compose.yml、.github/workflows/、nginx/、tests/、前端 vitest。总览见 [README](README.md)。

## 结论

设施层的**正面基础相当扎实**：两侧镜像 pin digest、CI secrets 全程 fail-fast（TLS 配对校验 + chmod 600）、uv.lock/pnpm-lock 已提交、conftest 零外部依赖、甚至有 test_deploy_workflow.py / test_dockerfiles.py 这类设施自检测试、nginx TLS 配置现代化。

核心短板是**质量门禁整体缺位**（CI 只有部署、后端无 lint/类型工具、build 不跑 typecheck）与**本机工作区的敏感文件权限**。1 项 P1（敏感文件 644）、3 项 P1（门禁）、9 项 P2。

## 问题清单

### H1 · TLS 私钥与用户数据库散落仓库根目录，且权限 644（P1）

**证据**：
- 仓库根存在 `jdmatch.site.key`（TLS 私钥）、`jdmatch.site.key.expired-*`、`*.crt/*.pem/*.csr`、`jobmatch.db`（2.4MB 用户数据）+ WAL/SHM + **19 个 `jobmatch.db.bak.*` 备份**；
- 权限实测：`ls -la` → `.env`、`jdmatch.site.key`、`jobmatch.db` 均为 `-rw-r--r--`（**全局可读**）。对照：`deploy.yml` 在服务器端明确执行 `chmod 600`（Upload code 后播种 .env 步骤），说明 600 是项目自认的标准；
- git 泄露路径已排除（正面）：`git ls-files` 仅命中 pnpm-lock.yaml；`.gitignore` 覆盖完整（`jdmatch.site*`:5、`*.pem`/`*.db`:27-28、`/*.yaml`:95、`*.db.bak.*`:74-75、`*.db-shm/-wal`），`git check-ignore` 逐一验证通过。

**根因**：这些文件是本地开发/部署的合法工作产物（compose 挂载 `./jdmatch.site.key` 进 nginx，docker-compose.yml:11-12），问题仅在**存放位置（仓库根）与权限（644）**。

**改进建议**：① 密钥移入 `nginx/certs/`（.gitignore 已覆盖该路径）或服务器侧管理，compose 路径同步改；② 本机执行 `chmod 600 .env jdmatch.site.key jobmatch.db*`；③ 19 个 db 备份移入 `backups/`（.dockerignore 已排除该目录）或清理。

**验收标准**：✅ `ls -l jdmatch.site.key .env` 权限为 600；✅ 仓库根不再有 `jobmatch.db.bak.*`；✅ `git status` 仍显示这些文件未跟踪。

### E1 · CI 无质量门禁：唯一 workflow 是部署，部署不等测试（P1）

**证据**：
- `.github/workflows/` 仅 `deploy.yml`；全文无 pytest/vitest/eslint/tsc 步骤，push main 直接构建部署；
- 后端 49 个测试文件、前端 39 个测试文件（vitest）**只能在本地跑**；
- 项目自身已意识到风险——`tests/test_deploy_workflow.py` 存在，但对 workflow 文件做字符串断言，不等于执行测试。

**影响**：类型错误、回归、契约漂移全部依赖开发者本地自觉（结合 [02](02-frontend.md) F7「build 不跑 typecheck」，前端类型错误可静默上线）。

**改进建议**：不动「唯一 workflow」约束（项目硬规则），在 deploy.yml 的构建 job **之前**加一个前置 job（`test`：pytest + vitest + tsc + eslint），deploy job `needs: test`。纯文档提交可复用 commit message `[skip ci]` 既有约定。

**验收标准**：✅ deploy.yml 出现 `needs` 依赖测试 job；✅ 在分支上推送一个故意 `assert False` 的测试，CI 红灯且未进入部署。

### E2 · 后端零 lint/type 工具，前端 lint 存在但不进 CI（P1）

**证据**：
- 后端：无 ruff.toml/.ruff.toml，`pyproject.toml` 无 `[tool.ruff]`（仅 `[tool.pyrefly]`:35-36，该工具非 lint 门禁）；无 mypy；
- 前端：`.eslintrc.json` 与 lint/typecheck 脚本存在，但 CI 不执行（见 E1）、pre-commit 无绑定。

**改进建议**：pyproject 加 `[tool.ruff]`（lint + format），先以 `ruff check --statistics` 看存量告警规模，采用 `--fix` 批量清理后固化规则；前端接入 E1 的前置 job。

**验收标准**：✅ `uv run ruff check app/` 退出码 0；✅ CI job 中出现 ruff/eslint 步骤。

### H2 · 根 `.dockerignore` 不排 TLS 私钥/证书/根目录 yaml（P2）

**证据**：`.dockerignore`（22 行）排除了 `.env`、`*.db`、`*.db.bak.*`、`frontend`、`tests` 等，但未排 `*.key/*.crt/*.pem/*.csr` 与根目录 `*.yaml`（playwright 快照）。

**精确裁定**：**镜像层无泄露**——Dockerfile COPY 为白名单式（:49,:94-96 仅 pyproject/app/run.py/alembic.ini/migrations/scripts）；CI 路径下 runner checkout 不含未跟踪文件，构建上下文也无私钥。风险仅限**本机手跑 `docker compose build` 时**私钥进入本地 daemon 构建上下文（build cache 持久化）。降为 P2。

**改进建议**：`.dockerignore` 追加 `*.key`、`*.crt`、`*.pem`、`*.csr`、`*.yaml`、`nginx/`、`docs/`、`backups/`。

**验收标准**：✅ 本机执行 `docker build . 2>&1 | head` 前先 `tar` 校验 context：或直接 `grep -c "key" .dockerignore` ≥ 1。

### E3 · 后端容器以 root 运行（P2）

**证据**：根 `Dockerfile`（106 行）无 USER 指令（grep USER/useradd/adduser 为空）；对照正面实现：`frontend/Dockerfile:52-61` 有 `adduser nodeapp` + `USER nodeapp`。

**改进建议**：后端镜像加非 root 用户；注意 pdf_export 的 playwright/chromium 已因容器环境传 `--no-sandbox`（pdf_export.py:12,232），切非 root 后可评估移除该 flag（Chromium 非 root 下可不用 --no-sandbox）。

**验收标准**：✅ `docker run --rm <backend-image> whoami` 输出非 root。

### E4 · nginx 无 CSP；`/assets/` location 因 add_header 继承语义丢失安全头（P2）

**证据**：
- `nginx/nginx.ssl.conf:90-93`：HSTS（max-age=31536000; includeSubDomains，无 preload）、X-Content-Type-Options、X-Frame-Options、Referrer-Policy 齐全，**无 Content-Security-Policy**；
- `:110-121`：`/assets/` location 内有自己的 `add_header`，nginx 的 add_header 继承规则（父级 header 在子级声明任一 add_header 时全部失效）导致静态资源响应丢失全部安全头。

**改进建议**：CSP 至少加 `default-src 'self'` + 明确放行清单（渐进式，先 report-only）；`/assets/` location 复制父级安全头四行。

**验收标准**：✅ `curl -sI https://<域名>/assets/<任一文件>` 响应含 HSTS 等头；✅ 主文档响应含 CSP 头。

### E5 · 部分 CI/compose 引用未 pin digest（P2）

**证据**：`.github/workflows/deploy.yml:77` `actions/checkout@v5`（按 tag）；`docker-compose.yml:4` `nginx:1.27-alpine`（仅 tag）。对照：两侧应用镜像均已 pin digest（Dockerfile:11、frontend/Dockerfile:4）。

**改进建议**：checkout pin 到 commit SHA；nginx 镜像 pin digest（与项目「基础镜像必须 pin digest」既有规则对齐）。

### E6 · pytest 无独立配置文件（P2）

**证据**：无 pytest.ini / setup.cfg / pyproject `[tool.pytest.ini_options]`，配置仅隐式依赖 `tests/conftest.py`（临时 SQLite 隔离，conftest.py:1-17）。`--basetemp` 等约束只能靠记忆传参。

**改进建议**：pyproject 加 `[tool.pytest.ini_options]`，固化 `addopts = "--basetemp=.pytest-tmp"` 等本机约束，防新环境踩坑。

### H3 · 依赖版本滞后与废弃包（P2 · 待核）

**证据**（凭版本号判断，未联网核 CVE）：
- `frontend/package.json:9`：`packageManager: pnpm@8.14.3`（pnpm 10 已发布）；
- `frontend/package.json:14`：`@google/generative-ai ^0.24.1`——该 SDK 已被 Google 标记 deprecated（转向 @google/genai），**待核**；
- `pyproject.toml:21-24`：`langchain>=0.2 / langgraph>=0.2 / langchain-openai>=0.1` 下限落后多个大版本，实际锁定值以 uv.lock 为准，**待核**。

**改进建议**：先 `uv tree` / `pnpm outdated` 核实实际锁定版本；`@google/generative-ai` 若确实在用，排期迁移到官方新 SDK。

### E7 · frontend 服务无 healthcheck；compose 细节（P2）

**证据**：`docker-compose.yml:75-100` frontend 服务无 healthcheck（backend :59-72、nginx :23-28 均有）；`docker-compose.yml:11-12` 挂载仓库根私钥（配合 H1 整改路径一并调整）。

## 通过项

| 检查项 | 结论 | 证据 |
| --- | --- | --- |
| git 凭据卫生 | TLS 密钥/证书/db/yaml 快照全部未被跟踪，.gitignore 覆盖完整且 check-ignore 逐一通过 | git ls-files；git check-ignore |
| 镜像 pin | 后端 python:3.12-slim@sha256:5e2b…、前端 node:22-alpine@sha256:0e17… 均按 digest | Dockerfile:11；frontend/Dockerfile:4 |
| CI secrets 纪律 | TLS_CERT/TLS_KEY/SSH_PRIVATE_KEY 经 Secrets 注入，落盘 chmod 600 + openssl 配对校验 fail-fast；permissions: contents: read 最小化 | deploy.yml:62-63,96-133 |
| 测试资产 | 后端 49 文件（含设施自检 test_deploy_workflow/test_dockerfiles）、前端 39 文件；conftest 零外部网络依赖；测试无真实密钥/生产 URL | tests/ 清单；conftest.py:1-17 |
| nginx TLS | TLSv1.2/1.3、ECDHE-only、session tickets off、OCSP stapling；XFF/X-Real-IP 全 location 传递；80→443、www→裸域跳转齐全 | nginx.ssl.conf:73-87,116-156 |
| 部署脚本 | deploy.sh 无硬编码密钥/生产地址；rsync 排除表覆盖 .git/.venv/db/.env 等；`--partial` 而非禁用的 `--append`（2026-10-28 事故复盘已固化进注释） | deploy.sh:93-143；deploy.yml:151-175 |

## 交付前撤销的指控

| 原指控 | 撤销原因 |
| --- | --- |
| 「rsync 未排私钥会把私钥上传生产服务器」（原 C4/P1） | CI 在全新 runner 上 `actions/checkout`，未跟踪文件（私钥/证书/yaml/db 备份）**不存在于工作区**，rsync 无从上传；deploy.yml:20-22 注释亦已说明。生产私钥由 Secrets 路径或人工放置，属预期运维 |
| 「`.env` 含生产密钥放工作区是风险」（原 A4/P1） | `.env` 在工作区是 12-Factor 的正常实践且已 gitignore；唯一真实问题是权限 644，已并入 H1 |
| 「根目录 auth.yaml/reg.yaml 等含凭据」 | 实读内容为 playwright-cli ARIA 页面快照（`- generic [ref=eN]`），无任何敏感字段；.gitignore:95 注释亦明示 |
