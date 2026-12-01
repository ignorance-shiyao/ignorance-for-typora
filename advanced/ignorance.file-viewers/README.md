# Ignorance File Viewers

在 Typora 编辑区预览非 Markdown 文件。在文件树里点开文件即可。扩展请求读取当前打开的文件夹，用于保存代码前核对磁盘内容。扩展仅申请运行 stat，用于核对文件写权限。

文件树默认只列 Markdown 和纯文本，要显示其他文件，在设置 ▸ 文件把文件树过滤改为「全部文件」，重启 Typora。

| 类型 | 扩展名 | 预览方式 |
|---|---|---|
| 结构化数据 | json、yaml、yml、toml、xml | 可折叠的树，可切到源码；解析出错时显示中文错误并回到源码；大于 10 MB 仅显示源码 |
| 代码与网页 | html、htm、vue、svelte、css、scss、less、js、mjs、cjs、ts、tsx、jsx、py、java、kt、kts、swift、cs、dart、go、rs、c、cpp、cc、cxx、h、hpp、php、rb、lua、sh、bash、zsh、fish、ps1、sql、graphql、gql、proto | 带行号和语法着色的源码，可编辑并保存（Tab 缩进、⌘S、自动换行）；HTML 另有无脚本沙箱预览、窄屏与并排模式 |
| 常见配置与日志 | ini、env、conf、cfg、properties、editorconfig、dockerfile、mk、diff、patch、log | 可编辑源码；支持配置赋值、Makefile、Diff 增删行与日志级别着色 |
| Office 与表格 | docx、xlsx、pptx、csv、tsv | 只读文档与表格预览：docx 带目录文档视图，xlsx/csv/tsv 支持表格搜索、自动换行、分页加载（xlsx 另支持多表切换与合并单元格），pptx 按页展示文字、表格、插图与演讲者备注 |

## 限制

- Typora 按扩展名打开插件预览，例如 `sample.env`、`service.conf`、`sample.dockerfile`。文件名恰好为 `.env` 或 `Dockerfile` 时，宿主不会调用插件预览。

- 代码保存前会核对磁盘内容。文件无写权限、存在外部修改或无法核对时，原文件不会写入，草稿仍可复制。Typora 的文本读取接口会去掉 UTF-8 BOM，因此仅增删 BOM 无法检出。核对和写入是两个调用，期间发生的修改仍可能被覆盖。

- HTML 预览在无脚本沙箱 iframe（`sandbox=""` 与严格 CSP）中渲染当前编辑内容：页面脚本不执行，仅允许内联样式与 `data:` 内嵌资源，外部网络资源与相对路径资源均不加载。
- 代码着色是按语言的正则规则，不做语法解析：JavaScript 的正则字面量、模板字符串里的表达式、Python 的 f-string 内部不单独着色；Rust 的生命周期、C 的宏参数按普通文本处理；源码超过 262,144 个 UTF-16 代码单元，或任一行超过 16,384 个代码单元时，编辑器停止着色并显示「纯文本」。
- Office 只支持 docx、xlsx、pptx，属于只读内容预览，并非保真 Office 渲染。xlsx 日期按单元格的日期格式显示为 `YYYY-MM-DD`（带时间时加 `HH:mm`），未带日期格式或非常规格式仍可能显示日期序列号，公式只显示缓存值；pptx 不还原复杂版式、动画与图表；docx 的页眉页脚、文本框可能丢失。

## 第三方库

以下库取自各自的发布包，除 js-yaml 删去末尾的 sourceMappingURL 注释外未做修改，许可文本放在使用它的文件夹里。

| 库 | 版本 | 许可 | 用途 | 文件 |
|---|---|---|---|---|
| js-yaml | 4.3.2 | MIT | 解析 YAML | `viewers/data/js-yaml.js`（发布包的 `dist/js-yaml.js`） |
| smol-toml | 1.9.1 | BSD-3-Clause | 解析 TOML | `viewers/data/smol-toml/`（发布包的 `dist/*.js`） |
| JSZip | 3.10.2 | MIT | 解压 xlsx、pptx | `viewers/office/jszip.js`（发布包的 `dist/jszip.js`） |
| mammoth | 1.13.0 | BSD-2-Clause | docx 转 HTML | `viewers/office/mammoth.browser.js`（发布包的 `mammoth.browser.js`） |


## 许可

MIT，见 `LICENSE`。
