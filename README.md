# 工业企业能碳管理平台

面向工业企业的能碳 SaaS 前端原型，采用 React、TypeScript 与 Vite 构建。项目包含数据管理、能源监测与分析、碳排放核算与合规、能碳资产运营与策略四个模块，并使用集中式 Mock 数据支撑演示交互。

## 目录

- `docs/`：产品范围、页面、设计、交互、数据与验收文档
- `reference/`：参考 HTML 页面与截图
- `src/`：应用、布局、组件、图表、业务模块及基础设施
- `tests/`：交互测试与视觉测试

## 本地运行

```bash
npm install
npm run dev
```

质量检查命令：`npm run typecheck`、`npm run lint`、`npm run test`、`npm run build`。

## 数据导入后端（本地验证版）

能源数据导入现接入本机 Node.js 服务和 SQLite，其他模块仍主要使用前端 Mock。已在 Node.js 26.13.0 验证；新增 ExcelJS 4.4.0 用于读取真实工作簿。

`npm run dev` 同时提供前端和 `/api/energy-import` 接口，打开 [数据导入](http://localhost:5173/Generic_Energy_Carbon_Platform/data-management/energy-import)。选择本页模板填写的 Excel，核对后确认保存；上传页和结果页可「查看已保存数据」。不再根据文件名返回固定示例。

数据库默认在 `.local/energy-import.sqlite`，原文件、预览、处理选择及保存前后记录均存于本机，刷新或重启后已保存记录仍可查询。该目录不提交 Git；可用 `ENERGY_IMPORT_DB` 指定独立验证数据库。现有内存示例不会自动导入数据库。其他台账和分析页面尚未接通这份数据库。

`npm run backend` 可单独启动仅提供 API 的后端（127.0.0.1:3001，`PORT` 可调整），用于接口调试；浏览器页面默认仍通过 Vite 的同源接口访问。`npx vite preview` 同样带本地导入接口；GitHub Pages 静态托管不能运行此后端，接口不可用时页面提示失败。

当前为固定企业、固定本机操作者的验证环境，只接受本机同源请求，未实施登录、多租户权限或生产部署。支持范围、PRD差异、接口和验证记录见 [导入后端说明](docs/26-能源数据导入-本地后端.md)。不要将本地验证数据用于正式核算。

## DeepSeek 助手问答（本地验证版）

三个助手支持共用 DeepSeek 工具问答，首页诊断和 Word 报告继续采用现有确定性计算。模型可按问题查询本次快照、比较月份、读取成本分解和进行临时预算试算；尚未接入生产数据库或解析附件正文。

将 `.env.example` 复制为项目根目录 `.env.local`，填入 `DEEPSEEK_API_KEY`。`DEEPSEEK_MODEL` 默认 `deepseek-v4.1-flash-1017`，默认网关为 `http://180.213.184.159:7588/v1`。使用其他网关时，在 `DEEPSEEK_BASE_URL` 填写基础地址并保留网关要求的 `/v1` 等路径前缀，助手问答和报告生成共用该地址。密钥只由后端读取，`.env.local` 已被 Git 忽略。系统环境变量优先于文件配置。

配置或修改后重启 `npm run dev`（前后端一起运行），或重启独立的 `npm run backend`。重新打开助手并生成新一轮分析。`/api/balance-ai/health` 中 `mode: deepseek` 只表示已配置，不代表密钥有效；真实问答成功才显示“DeepSeek 智能问答”。没有密钥时使用明确标识的本地规则问答；配置了密钥但认证失败、超时或回答未通过校验时提示失败并保留输入，不偷偷返回规则答案。

能效诊断报告的 PDF 由 Node 服务调用 Chromium、Chrome 或 Edge 排版。服务端需安装可用的浏览器和微软雅黑。浏览器位于非默认安装路径时，设置 `BALANCE_REPORT_BROWSER` 为可执行文件的绝对路径，然后重启服务。Word 由页面生成，无需在服务端安装 Microsoft Word。

开发验证默认注入模拟模型接口，不消耗真实 API 额度。接入设计、官方接口依据、验证结果与待完成事项见 [DeepSeek 智能问答接入](docs/37-DeepSeek智能问答接入.md)。静态 Pages 无法运行该后端。

## PM 需求工作台

运行 `npm run dev` 后，打开 [本地工作台](http://localhost:5173/Generic_Energy_Carbon_Platform/workbench.html)。左侧运行交互原型，右侧阅读并修订绑定的 PRD：所有功能统一读取完整主 PRD 对应章节，数据导入位于3.5.1节；23号文件仅保留迁移指引。支持需求定位、单侧展开、章节查找、搜索与参考阅读。

本机开发入口点击“编辑正文”，可直接修订段落、标题文字、列表和表格内容；本地 Markdown 图片下方可替换、删除，删除后可在保存前恢复。保存写回当前绑定的 Markdown 源文件；取消不写入图片，删除不清理原图片文件。源文件被其他操作修改时拒绝覆盖并保留编辑；固定版本和参考资料只读。此前的底部修改输入、评审记录与基线界面已移除，本机旧记录仍可从“导出”备份。

保存 PRD 或修改原型业务源码后，工作台自动调用已登录的本机 Codex CLI，在隔离副本调整另一侧，类型、关联和原文件冲突检查通过后应用结果。顶部查看真实同步进度、失败原因及任务资料，可暂停或重试。浏览器中的模拟数据操作不触发同步。执行使用现有账号额度；服务、CLI或模型不可用时显示失败，不能将保存成功视为同步成功。首次启用仅记录当前内容作为起点，不宣称历史需求已经一致。

需要固定版本时运行 `npm run workbench:publish -- --summary "变更说明"`，输出位于 `outputs/workbench-reviews/版本/`；通过本地 HTTP 服务打开。普通 `npm run build` 仍构建原平台入口。

详细规则见 `docs/20-prototype-prd-workbench.md`，变更记录见 `docs/workbench-CHANGELOG.md`。

## GitHub Pages

推送到 `main` 分支后，`.github/workflows/deploy-pages.yml` 会自动执行质量检查、构建并发布 `dist`。线上版本使用 Hash 路由，确保 GitHub Pages 刷新业务页面时不会返回 404。
