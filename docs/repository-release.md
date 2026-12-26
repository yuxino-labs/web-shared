# 官网安装包与正式版本

[repositoryRelease.ts](../product-ui/repositoryRelease.ts) 在构建阶段核对 GitHub 正式发布。页面读取本次构建的结果，访客不会为了展示下载按钮而请求 GitHub API。用户主动点击下载时仍会访问 GitHub。

模块只接受下列公开仓库，仓库名需与表中大小写一致。每个站点在源码中定义自己的安装包清单。所有必需文件来自同一标签。

| 仓库 | 针对用户提供的文件 |
| --- | --- |
| [Mimi](https://github.com/yuxino/Mimi/releases/latest) | Apple 芯片和 Intel DMG、Windows EXE、MSI 和便携 ZIP、Linux AppImage 和 DEB、Android APK |
| [Kiri](https://github.com/yuxino/Kiri/releases/latest) | 通用 DMG、Windows EXE 和便携 ZIP、Linux DEB |
| [Fuwa](https://github.com/yuxino/Fuwa/releases/latest) | 通用 DMG |
| [Force](https://github.com/yuxino/Force/releases/latest) | 两种架构的 DMG、Windows ZIP、Linux tar.gz、SHA256SUMS |

## 核验与回退

1. 构建用 Node 24 对 GitHub 的 [Latest 入口](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) 发送匿名 HEAD 请求。只接受目标仓库的正式数字版本标签，例如 `v1.2.3`。不查询发布列表，不选择 Beta，不使用第三方版本号。
2. 对每个预期文件，通过 Latest 获取 GitHub 返回的固定标签地址，逐项核对仓库、标签和文件名。第一次跳转不足以证明文件存在。继续检查固定地址和 GitHub 文件存储返回的状态、附件名以及正整数字节数。最后再次查 Latest，期间换版则整批作废。
3. 结果仅保留格式版本 `schema: 1`、`repository`、`tag`、核验时间 `checkedAt`（Unix 毫秒）和 `assets`。每个文件包含 `name`、GitHub 固定标签地址 `url` 和 `size`。不存储临时签名地址。检查只覆盖下载可达性与元数据，不能替代应用签名或包体摘要验证。
4. 遇到缺包、超时、限流、撤回、跳转规则变化或文件名不合时，构建记录错误并输出空快照。发布时可选择让构建失败。不要沿用上次核验文件，也不要把失败记成成功。默认总超时 15 秒，可传入 `timeoutMs` 和 `signal`。核对 N 个文件需 2 + 3N 次 HEAD 请求。

## 接入示例

把以下配置放在站点自己的源码中，构建和客户端共用。示例文件名取自 [Mimi 正式发布](https://github.com/yuxino/Mimi/releases/latest)。`files(version, tag)` 接收去掉 v 的数字版本和原始标签，返回稳定的平台键与精确文件名，不能接受用户输入的路径。

```ts
export const mimi = {
  repository: "yuxino/Mimi",
  files(version: string) {
    const prefix = `mimi_${version}_`;
    return {
      macosArm64: prefix + "aarch64.dmg", macosIntel: prefix + "x64.dmg",
      windowsExe: prefix + "x64-setup.exe", windowsMsi: prefix + "x64_en-US.msi",
      windowsPortable: prefix + "x64-portable.zip", linuxAppImage: prefix + "amd64.AppImage",
      linuxDeb: prefix + "amd64.deb", android: prefix + "android.apk",
    };
  },
} as const;
```

在受信任的构建入口只核对一次，所有语言共用结果。把下面的 `define` 合入打包配置。离线构建和开发预览可直接使用 `null`。不要在 React 渲染、单页预渲染循环或访客浏览器中调用核验器。

```ts
import { verifyRepositoryRelease } from "./src/repositoryRelease.ts";
import { mimi } from "./src/mimi.ts";

const snapshot = await verifyRepositoryRelease(mimi).catch(error => {
  console.warn("Using the GitHub Latest page.", error.message);
  return null;
});
const define = { __APP_RELEASE__: JSON.stringify(snapshot) };
```

在站点模块顶层创建一次读取器。只接受本次受信任构建生成的数据。结构校验无法证明第三方数据的来源。显示版本和链接时始终读取同一份结果。

```ts
import { useSyncExternalStore } from "react";
import { createRepositoryRelease } from "./repositoryRelease.ts";
import { mimi } from "./mimi.ts";

declare const __APP_RELEASE__: unknown;
const store = createRepositoryRelease<keyof ReturnType<typeof mimi.files>>(
  mimi, typeof __APP_RELEASE__ === "undefined" ? null : __APP_RELEASE__,
);

export function useAndroidDownload() {
  const release = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return { tag: release?.tag ?? null, href: release?.assets.android.url ?? store.latest };
}
```

服务端和首次渲染使用永久 Latest 页面。没有可核验的版本时，按钮应写明会打开 GitHub，不显示确定版本或承诺直接下载。无论是否显示直链，都应保留单独的最新发布页入口。

## 时效和撤回

- 订阅后，读取器按终端时钟检查快照。默认有效期为核验后 24 小时，第三个参数可指定毫秒数。到期、时间在未来、离线或数据不完整时返回 `null`。网页恢复、可见性或联网状态变化会重新检查期限。不会轮询、读取本地缓存或发送请求。
- 每次应用正式发布、替换安装包、回滚或撤回时，重新构建并发布对应官网。需要立即解除固定链接时，发布空快照。核验使用 GitHub 当前选择的 Latest，允许维护者有意回滚到较早的正式版本。
- 静态快照只能证明核验时的状态。原页面无法实时得知远端撤包，过期或刷新到新构建前仍可能显示旧标签。若业务需要每次点击都跟随最新版本，直接使用 `store.latest`。此模块不提供后台更新服务。
- 仅在需要展示某次核验结果时使用具体标签，勿把 `checkedAt` 当作发布时间。验证器不读取私有项目或请求访问令牌。

运行 `npm test` 检查离线夹具。真实发布核验另在受信任构建中执行。
