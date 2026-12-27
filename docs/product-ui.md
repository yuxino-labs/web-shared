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

上表七站和 `tick-web`、`pyfl-web`、`viva-web`、`vido-web`、`osu-web` 可选用同一套页头。一次同步链接、样式和[数据源](../product-ui/repositoryStars.ts)，每份文件的摘要都写入站点锁。Koma 的目录为 `src/client/shared/`，其余为 `src/`。Kiri 和 Force 已有自己的同名模块，共享数据源在这两站命名为 `productStars.ts`，保留原文件。

```sh
node scripts/sync-product-ui.mjs --root .. --only mimi-web --stars-only --write
node scripts/sync-product-ui.mjs --root .. --only mimi-web --stars-only --check
```

页面模块创建一次数据源，语言切换复用。接入点用本站包名选公开仓库，传入本地化的无障碍名称。停用旧的星数请求、首屏替换脚本和窄屏隐藏数字的规则。原有下载版本、署名等请求需要分别核对。同步检查只校验文件，不会代替站点接线和浏览器验收。

```tsx
import { createRepositoryStars, starRepositories } from "./repositoryStars";
import { RepositoryStarLink } from "./RepositoryLink";
import "./repository-link.css";

const stars = createRepositoryStars(starRepositories["mimi-web"], { shields: true });

export function HeaderStars({ language, label }: { language: string; label: string }) {
  return <RepositoryStarLink source={stars} language={language} label={label} />;
}
```

静态站用相同组件生成 HTML。客户端仅从数据模块导入 `bindRepositoryStars(anchor, stars, language, label)`，保留两个内联图标，只更新数字和辅助说明。卸载或原地换语言时调用它返回的解绑函数。链接目标必须与数据源对应。可选的构建步骤调用 `await readRepositoryStarSnapshot("mimi-web")` 一次，把有效结果传给 `{ snapshot }`。失败时保留原核对时间，不能把构建时间写成查询时间。

- 一般情况下，每个可见页面三分钟内发一次 [Shields 动态 JSON](https://shields.io/badges/dynamic-json-badge) 请求。仓库名和查询字段固定。浏览器不直接访问 GitHub API，不带凭据、页面路径或用户输入。第三方仍能看到站点来源和网络地址。只在允许该域的公开页接入，编辑器和私密页保留普通 GitHub 链接。
- 零是有效值。核对时间记录收到有效响应的时刻，上游另有缓存。精确值在三分钟后标为过期，以点线及标题时间提示，满一天移除。同源标签页用 `sessionStorage` 复用精确值与冷却期限，禁用时退回内存。页面隐藏、离线或已卸载时不拉取，回前台、联网或历史恢复时再判断。
- 一次刷新总计最多五秒。缺少可用精确值且开启 `shields` 时，主查询失败才尝试一次普通徽章。缩写始终带 `≈`，不会覆盖精确值。限流按可见的 `Retry-After` 和重置时间取较晚者，403 或 429 缺少期限时至少等一分钟。未知值显示短横，图标和仓库链接不消失。
- 在 320、342、375 和 390 像素宽度核对五位数、RTL、长品牌、返回与键盘焦点。预留单行图标、星形、数字和至少 44 像素触摸高度。空间紧张时优先收起重复副标题和多余间距，保留主操作与当前语言。

## 单独接入语言反馈

同一批站点可单独同步 [语言反馈](locale-arrival.md) 的脚本与样式。两份文件一起校验。全量升级只维护已选择接入的反馈模块。各站原有链接、路由和选中项仍由站点维护。

```sh
node scripts/sync-product-ui.mjs --root .. --only koma --locale-only --write
node scripts/sync-product-ui.mjs --root .. --only koma --locale-only --check
```

## 单独接入发布信息

`mimi-web`、`kiri-web`、`fuwa-web` 和 `force-web` 可单独同步 [repositoryRelease.ts](../product-ui/repositoryRelease.ts) 到 `src/`。保留各站平台清单和下载入口。按[构建与回退说明](repository-release.md)在构建时核对一次必需安装包，移除原先由访客浏览器发起的版本查询。快照不完整或过期时，链接指向对应仓库的 GitHub Latest 页面，避免承诺直接下载或标注未确认的版本。

```sh
node scripts/sync-product-ui.mjs --root .. --only fuwa-web --release-only --write
node scripts/sync-product-ui.mjs --root .. --only fuwa-web --release-only --check
```

## 共享源码与站点格式化

一份组件只在 `web-shared/product-ui` 维护。站点自己的适配、文案和品牌样式放在单独文件。各组选择性同步需要显式指定站点，一次只选一组。先预览再写入，最后按相同参数运行 `--check`。全量检查会保留已接入组件，允许锁文件的属性顺序和 JSON 缩进不同，源码仍按 LF 行尾的完整摘要核对。

如果格式化器会重写同步文件，优先只格式化站点自有改动。确需配置例外时，仅在格式化步骤逐个列出已经锁定的共享源码路径，保留类型、静态检查、测试和同步校验。不要排除整个目录或关闭全站检查。要改变共享格式，先在上游修改、验证并统一同步。若本地文件已被改写，先核对差异并保留人工改动，不要手改摘要或强制覆盖。

## 单独接入产品图标

[图标样式](../product-ui/product-icon.css) 只应用于标记了 `data-product-icon` 的品牌图片。页头 38px，视口不超过 840px 时为 34px，页脚固定 34px。用人物原稿的透明轮廓，保留白衣、发丝和画内装饰。图片及外层容器都不铺底、不描边、不加阴影、不裁圆。同步后在浅深主题检查实际像素，避免把原生图标的白底圆角板带到网站。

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
- [RepositoryLink.ts](../product-ui/RepositoryLink.ts) 和 [repository-link.css](../product-ui/repository-link.css) 提供各站共用的 GitHub 入口，点图标或星数都打开项目仓库。普通静态链接继续使用 `RepositoryLink`，带自动计数的页头统一使用 `RepositoryStarLink`。
- [LocalePostcard.tsx](../product-ui/LocalePostcard.tsx) 和 [postcard.css](../product-ui/postcard.css) 提供语言菜单插画。站点负责传入当前语言、面板类名和带 `lang` 的语言链接。指针和键盘焦点都能预览，静态双语页面可传入 `staticAlternative`。19 个语种各有一幅地标插画。新增语言时在 `Landmark` 中画出单独的轮廓，并补充 [渲染测试](../tests/postcard.test.mjs)。
- [vido](../product-ui/vido/) 存放 Fuwa、Kiri、Koe 和 Hachime 共用的 React 播放器、样式、播放逻辑、[来源](../product-ui/vido/SOURCE.md)和 [MIT 许可证](../product-ui/vido/LICENSE)。媒体文件、字幕、按钮翻译和视频章节由各站维护。Koma 的播放逻辑与登录态和时间轴相关，单独维护。

## 安全升级和回退

1. 选择已审核的 `web-shared` 提交，先在这里改共享文件并跑 `npm ci`、`npm test`。预览列出的路径应与本次需求一致。
2. 第一次同步以[各站接入时的清单](../product-ui/baseline.json)为依据。后续同步比对站点自己的锁文件。清单只保存摘要，行尾按 LF 比对。脚本只接受已知版本或与目标完全一致的文件。遇到无法识别的本地编辑、缺失文件、软链接或不符合要求的主题入口时，先检查目标，不尝试强制覆盖。可以先用 `--only` 升级其他站。
3. 有本地差异时先核对该站的 `git diff`。把通用调整合入这里的源文件，把站点特有样式放在站点的独立样式表中。保留并核对原有工作后再同步。不要手改锁文件绕过检查。
4. 在目标站检查差异，按该站说明测试和构建。至少复核桌面、手机、键盘操作和明暗模式，确认首屏底色、图标尺寸、语言菜单与播放器。将生成的文件与该站的 `product-ui.lock.json` 一起提交。站点可按自己的节奏发布，回退时一起回退这次站点提交。
5. 增加站点或新的共享文件时，先在站点准备好路径和组件引用，再在 [同步脚本](../scripts/sync-product-ui.mjs) 的 `sourcesFor` 中登记，补充已审核的初始摘要及 [测试](../tests/product-ui.test.mjs)。已有的区域语言策略和角色组件仍沿用原来的包导出及依赖锁定方式。
