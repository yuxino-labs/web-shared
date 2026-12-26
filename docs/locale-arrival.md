# 切换语言后的反馈

站点照常处理链接、语言偏好、锚点与正文。手动选了其他语言才记录一次，目标正文和选中项都就绪后再确认。普通访问、自动选语、刷新和历史返回不播。没有脚本时保留原生链接和当前语言标记。

同步 `localeArrival.ts` 与 `locale-arrival.css`，在页面头部加载样式。用已有的 `LocalePostcard` 时保留 `postcard.css`。组件复用目标菜单里匹配的地标，缺图或悬停预览不匹配时只显示语言名。没有插画的站点省略 `scene` 即可。

## 跨页链接

把记录动作放在站点已确认要跳转的普通点击分支里，传入最终的同源公开链接。以下示例使用已有的 `data-language` 和 `aria-current`。选择器按站点实际结构调整。

```ts
import { markLocaleChoice, confirmLocaleArrival } from "./localeArrival";

const selected = () =>
  document.querySelector<HTMLAnchorElement>('.language-menu a[aria-current="page"]');

document.addEventListener("click", event => {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest<HTMLAnchorElement>(".language-menu a[data-language]");
  const current = selected()?.dataset.language;
  if (!current || !link?.dataset.language) return;
  markLocaleChoice(event, { current, locale: link.dataset.language, href: link.href });
}, true);

confirmLocaleArrival(() => {
  const item = selected();
  if (!item?.dataset.language || item.closest("details")?.open) return;
  return {
    locale: item.dataset.language,
    label: item.textContent ?? "",
    lang: item.lang,
    scene: item.closest("details")?.querySelector(".railway-window"),
  };
});
```

有现成点击处理器时只加入调用，避免重复监听。静态页将上面的入口编译进原有首屏脚本，在菜单之前执行。这样即使应用还没加载，第一次点击也能被接住。目标页会等到文档可交互。纯客户端生成的菜单，在菜单渲染后调用确认。

跨页只在同一标签的 `sessionStorage` 暂存目标语种、公开路径和时间，取一次即移除，一分钟后失效。不要传用户资料路径。存储不可用时仍用原生链接和选中项，不推断用户意图。

## 页内更新

不传 `href`，选择只存在当前页面的内存里。React 在原有点击判断通过后、调用 `preventDefault()` 前记录。内容异步加载时等译文和菜单一起提交再确认，避免在旧正文上提前提示。

```tsx
markLocaleChoice(event.nativeEvent, { current: language, locale: next });
// 继续站点已有的切换逻辑。

useEffect(() => {
  confirmLocaleArrival(() => ({
    locale: renderedLanguage,
    label: renderedLabel,
    scene: menu.current?.querySelector(".railway-window"),
  }));
}, [renderedLanguage, renderedLabel]);
```

同一页面只用一份入口。同站迁移时移除原来的反馈层，保留路由和偏好逻辑。语言代码在记录和确认时要一致，显示名称用该语言自己的写法。

## 验收

- 手机冷启动时直接点另一语言，松手或失焦后仍能看到对应地标、语种和新正文。连续改选只保留最后一次，返回、刷新不重播。
- 断存储、慢加载、深浅色和短横屏分别检查。反馈层不抢焦点或触摸。底部有固定操作栏时，用 `--locale-arrival-offset` 留出栏高。
- 用键盘切换并实际点一次下面的控件。减少动态效果时仍显示静态图文，读屏只读一次语言名。核对控制台和网络，没有新增外站请求。
