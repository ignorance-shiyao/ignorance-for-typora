# Ignorance Workspace

将工作区跨笔记能力整合为单个扩展，共享同一份扫描调度、索引缓存与当前文档增量更新：

- **工作区搜索**（侧栏 + `search-workspace` 命令）：支持中文分词、短语、排除词、`path:` 与 `tag:` 筛选；支持方向键选择、回车展开、Esc 清空、切回保留搜索词、同名笔记直接显示区分目录及一键复制路径。
- **关系与反链**（关系侧栏）：反向链接、未链接提及与父子层级关系。
- **属性查询**（`query` 代码块）：按目录、标签与 Front Matter / 行内字段筛选、分组、汇总；表格视图未列出「文件」时自动在首列补上。
- **任务汇总**（`tasks` 代码块 + 任务侧栏）：按状态、截止日期、标签、优先级汇总跨文件任务（`due: next-7d` 与 `this-week` 等价，表示今天起七天；`calendar-week` 表示周一到周日）；侧栏默认展示逾期与未来七天，可切换逾期、今天、未来七天、无日期，窄宽度自动折叠元信息。
- **数值追踪**（`track` 代码块）：按实际日期距离绘制折线图、柱状图与热力图，折线图在缺数据日期处断开（填 0 与未填区分处理），阻止不同显式单位混算，跳过统计按缺日期/缺字段/非数字拆分，连续天数写明截止日期，窄编辑区自适应坐标字号。
- **间隔复习**（复习侧栏 + `rebuild-flashcards` / `export-flashcards` / `import-flashcards` 命令）：识别问答、多行问答与挖空卡片并按 SM-2 排期，重建索引保留失联排期，备份仍包含这些记录。同一笔记里同题不同答案会显示冲突提示，继续使用首张卡片及其原排期；支持 JSON 备份导出以及从备份文件或旧扩展 `storage.json` 校验后幂等导入排期。

## 索引更新说明

- 当前编辑中的笔记会随输入增量更新，双窗口同时编辑时互不清除对方的未保存草稿。
- 在 Typora 外部新增或删除的 Markdown 笔记，会在下次读取索引时自动核对文件列表并增量同步（默认间隔 5 秒）。
- 其他软件直接修改已有笔记内容时，因 Typora 的工作区文件列表不提供文件修改时间，插件不会自动全库重读；打开该笔记或执行「重建索引」即可同步最新内容。

## 配置与迁移

- `excludeFolders`：排除目录（默认 `templates/, archive/`）。旧六个独立扩展升级后请在设置中核对统一排除目录。
- `reviewReminders`：是否提醒复习到期卡片（默认开启）。
- 旧扩展排期迁移：Typora 扩展存储按扩展 ID 隔离，`ignorance.workspace` 不直接读取旧扩展目录。打开同一工作区后，可在复习侧栏点击「导入排期」或执行「导入复习排期」命令，选择旧扩展的 `~/.config/Typora/ExtensionData/ignorance.flashcards/storage.json`（或 `ignorance.vault/storage.json`），核对新增与冲突条数确认后完成幂等合并，原有排期不会被清除。
- 旧扩展升级核对清单（适用 `ignorance.property-query`、`ignorance.task-rollup`、`ignorance.value-track`、`ignorance.vault-search`、`ignorance.backlinks`、`ignorance.flashcards` 及 `ignorance.vault`）：
  1. 在 `ignorance.workspace` 设置中核对 `excludeFolders` 和 `reviewReminders` 与原配置一致。
  2. 若用过间隔复习，先按上述步骤导入复习排期并确认卡片与历史条数完整。
  3. 确认无误后再在 Typora 扩展管理或 `~/.config/Typora/Extensions/` 中停用/移除旧扩展，避免出现重复命令、重复侧栏与重复扫描。

查询、任务、追踪及侧栏在展示部分索引的结果时，会保留「索引不完整」状态。展开可查看已索引笔记数、触发的文件数或目录深度限制，以及读取失败文件的工作区相对路径。
