# 一次修改，多站升级

官网界面的源文件在 [product-ui](../product-ui/)。每个站点保留一份能直接编译的本地副本，用 `product-ui.lock.json` 记录各文件的 SHA-256。网站上线后不访问本仓库，也不增加运行时依赖。

## 同步

把要升级的仓库检出到同一个父目录，文件夹名使用下表里的仓库名。切换到 `web-shared`，使用 Node.js 22 或 24 执行。同步工具只用 Node 内置模块，不需要安装依赖、登录或网络。

```sh
# 默认只列出变化
node scripts/sync-product-ui.mjs --root ..
# 先选一个站试用
node scripts/sync-product-ui.mjs --root .. --only fuwa-web --write
node scripts/sync-product-ui.mjs --root .. --only fuwa-web --check
# 全量同步，再确认没有遗留差异
npm run ui:sync -- --root ..
npm run ui:check -- --root ..
```

`--root` 是站点父目录，省略时使用本仓库的上一级目录。`--only` 可重复，按仓库名选择多个站点。只要本地有指定的仓库就能运行。检查发现差异时退出码为 1。同步不切换分支、不提交、不推送、不触发部署。

| 仓库 | 共用范围 | 站点保留的部分 |
| --- | --- | --- |
| force-web | 布局和主题 | 静态页头、专注计时和下载 |
| fuwa-web | 布局、主题、语言插画和 Vido | 置顶演示、语言列表和视频内容 |
| kiri-web | 布局、主题、语言插画和 Vido | 编辑器、各语言的导航与素材，静态脚本放在 `site-public` |
| koe-web | 布局、主题、语言插画和 Vido | 浏览器字幕演示、语言列表和媒体素材 |
| meow-web | 布局、主题、语言插画和 Vido | Hachime 灰度演示、文档和截图 |
| mimi-web | 布局、主题和语言插画 | 字幕、剧场和翻译 |
| koma | 布局、主题和语言插画 | 工作区作用域、品牌色、登录状态和专用视频播放器 |

Koe 从 `515d5a5` 开始接入。该版本还没有共用文件，首次同步前用 `web-shared` 的 `5fe1612` 准备文件并在页面中留出首帧脚本位置。后续同步使用站点提交的 `product-ui.lock.json`。

## 单独接入 GitHub Star

[Star 数据源](../product-ui/repositoryStars.ts) 由 `mimi-web`、`tick-web`、`pyfl-web` 和 `viva-web` 分别选择接入。只同步数据源和它的锁项。首次接入必须显式选站。

```sh
node scripts/sync-product-ui.mjs --root .. --only mimi-web --stars-only --write
node scripts/sync-product-ui.mjs --root .. --only mimi-web --stars-only --check
```

每个仓库在页面模块中创建一次数据源，供不同语言和组件复用。默认只请求 GitHub。Mimi 保留已有的 Shields 后备，缩写数字始终标注约数。继续用站点自己的链接和文案，服务端渲染和没有有效数据时只显示 GitHub。

```ts
const stars = createRepositoryStars("yuxino/mimi", { shields: true });
const useStars = () => useSyncExternalStore(stars.subscribe, stars.getSnapshot, stars.getServerSnapshot);
```

回到前台、恢复网络或从前进后退缓存恢复时，按需检查。精确值在五分钟内复用，十五分钟后移除。请求只在可见页面启动，超时覆盖响应体，后备共享五秒总时长。切换语言时，同源标签页的 `sessionStorage` 只按仓库和来源记录下一次允许请求的时刻。禁用存储时仅在当前文档内退避。星数始终只在内存里。

## 单独接入产品图标

[图标样式](../product-ui/product-icon.css) 只应用于标记了 `data-product-icon` 的品牌图片。页头 38px，视口不超过 840px 时为 34px，页脚固定 34px。白底和 30% 圆角与网站用的方图一致。图内已有留白，网页不再缩放或裁圆。

可以在上表中的站点，以及 `viva-web`、`tick-web`、`vido-web`、`pyfl-web`、`osu-web` 单独同步图标样式。必须明确指定 `--only`。第一次同步只新增样式和对应的锁文件记录，保留其他文件的原有校验值。已接入的站点在常规全量同步时也会检查该样式。

```sh
node scripts/sync-product-ui.mjs --root .. --icons-only --only viva-web
node scripts/sync-product-ui.mjs --root .. --icons-only --only viva-web --write
node scripts/sync-product-ui.mjs --root .. --icons-only --only viva-web --check
```

在站点的客户端入口引入 `src/product-icon.css`，Koma 用 `src/client/styles/product-icon.css`。将经核对的 192 × 192 PNG 放到站点公开目录中的 `brand/product-icon.png`，由站点原有的资源路径函数生成网址。只在导航和页脚的品牌图片上添加该属性。没有图标的文字标识可保持原样。浏览器标签、分享卡片、人物原画和产品内的演示各有自己的图源，不随此命令修改。

## 改什么文件

- [family.css](../product-ui/family.css) 定义页头、主标题、按钮、首屏高度和响应式布局。按 Hachime 的图标外框，桌面页头 38px，宽度不超过 840px 时 34px，页脚 34px。站点负责图片留白、产品名和产品色。Koma 的根变量限定在工作区外壳中。
- [first-paint.html](../product-ui/first-paint.html) 在加载外部脚本前按手选偏好或系统主题设置背景和浏览器主题色。[appearance.js](../product-ui/appearance.js) 接管切换、跨标签同步和减少动效偏好，[appearance.css](../product-ui/appearance.css) 提供按钮样式与浅色、深色控件。同步只编辑 `index.html` 中 `theme-color` 和阻塞式 `appearance.js` 之间的片段。主题脚本需在首个外部样式表之前，站点的内容安全策略应允许该首帧片段。
- [RepositoryLink.ts](../product-ui/RepositoryLink.ts) 和 [repository-link.css](../product-ui/repository-link.css) 提供各站共用的 GitHub 入口，点图标或星数都打开项目仓库。站点负责传入本地化的准确星数、无障碍名称和核对日期。Force 构建时渲染同一组件。同步到旧检出时先将这两个文件原样放到 `src/`，Koma 放到 `src/client/shared/`。
- [LocalePostcard.tsx](../product-ui/LocalePostcard.tsx) 和 [postcard.css](../product-ui/postcard.css) 提供语言菜单插画。站点负责传入当前语言、面板类名和带 `lang` 的语言链接。指针和键盘焦点都能预览，静态双语页面可传入 `staticAlternative`。19 个语种各有一幅地标插画。新增语言时在 `Landmark` 中画出单独的轮廓，并补充 [渲染测试](../tests/postcard.test.mjs)。
- [vido](../product-ui/vido/) 存放 Fuwa、Kiri、Koe 和 Hachime 共用的 React 播放器、样式、播放逻辑、[来源](../product-ui/vido/SOURCE.md)和 [MIT 许可证](../product-ui/vido/LICENSE)。媒体文件、字幕、按钮翻译和视频章节由各站维护。Koma 的播放逻辑与登录态和时间轴相关，单独维护。

## 安全升级和回退

1. 选择已审核的 `web-shared` 提交，先在这里改共享文件并跑 `npm ci`、`npm test`。预览列出的路径应与本次需求一致。
2. 第一次同步以[各站接入时的清单](../product-ui/baseline.json)为依据。后续同步比对站点自己的锁文件。清单只保存摘要，行尾按 LF 比对。脚本只接受已知版本或与目标完全一致的文件。遇到无法识别的本地编辑、缺失文件、软链接或不符合要求的主题入口时，先检查目标，不尝试强制覆盖。可以先用 `--only` 升级其他站。
3. 有本地差异时先核对该站的 `git diff`。把通用调整合入这里的源文件，把站点特有样式放在站点的独立样式表中。保留并核对原有工作后再同步。不要手改锁文件绕过检查。
4. 在目标站检查差异，按该站说明测试和构建。至少复核桌面、手机、键盘操作和明暗模式，确认首屏底色、图标尺寸、语言菜单与播放器。将生成的文件与该站的 `product-ui.lock.json` 一起提交。站点可按自己的节奏发布，回退时一起回退这次站点提交。
5. 增加站点或新的共享文件时，先在站点准备好路径和组件引用，再在 [同步脚本](../scripts/sync-product-ui.mjs) 的 `sourcesFor` 中登记，补充已审核的初始摘要及 [测试](../tests/product-ui.test.mjs)。已有的区域语言策略和角色组件仍沿用原来的包导出及依赖锁定方式。
