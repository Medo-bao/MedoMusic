<p align="center">
  <img src="./Groove/Assets/AppList.targetsize-256_altform-lightunplated.png" width="72" height="72" alt="MedoMusic 图标">
</p>

<h1 align="center">MedoMusic</h1>

<p align="center"><strong>受 Windows Groove 启发的本地音乐播放器</strong></p>

<p align="center">Windows 10 / 11 · x64</p>

<p align="center">
  <a href="https://github.com/Medo-bao/MedoMusic/releases/latest"><strong>下载正式版</strong></a> ·
  <a href="#功能亮点">功能亮点</a> ·
  <a href="#界面预览">界面预览</a> ·
  <a href="#从源码运行">从源码运行</a>
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/03370f22-8cef-4a20-bc28-904c36708e08" width="900" alt="浅色主题下的歌单页面、歌曲列表和悬浮桌面歌词">
</p>

## 项目介绍

MedoMusic 面向习惯把音乐收藏在电脑上的用户。添加音乐文件夹后，可按歌曲、歌手或专辑浏览，也可以导入以前在 Groove、Zune 或其他播放器中整理的歌单。

播放时，详情页同步展示专辑封面、歌词和正在播放列表。切换到其他应用后，可以让桌面歌词继续悬浮显示。背景图片、玻璃透明度以及桌面歌词的字号和配色，都可以按自己的习惯调整。

## 功能亮点

| 功能 | 使用场景 |
| --- | --- |
| **音乐库与歌单** | 扫描 MP3、FLAC、WAV、M4A 等常见格式，支持搜索、收藏和创建歌单。可导入 `.zpl`、`.m3u` 和 `.m3u8` 播放列表。 |
| **同步歌词** | 读取内嵌歌词和同名 `.lrc` 文件，也可从 QQ 音乐、网易云音乐和 LRCLIB 自动匹配或手动挑选。支持预览和单曲时间校准。逐字高亮取决于歌词源是否提供逐字时间戳。 |
| **机器补译（实验功能）** | 默认关闭。可在「设置 → 歌词」中开启，仅将歌词源缺少中文译文的原文行发送给 Google Translate。服务可能受网络或 IP 限制，失败时保留原文和已有译文。 |
| **外观与可读性** | 液态玻璃默认关闭，可调节面板透明度、模糊度、边缘折射和高光。使用自定义背景时，智能文字增强会按背景明暗调整字色。非播放歌词默认跟随智能文字增强，也可选择固定或自定义颜色。 |
| **桌面歌词** | 调整字体、渐变色和悬浮窗位置。锁定后可以穿透悬浮窗操作后方的应用，也可使用捕获模式在 OBS 中采集歌词窗口。 |
| **声音增强** | 使用均衡器、音量均衡、清晰度、环绕和低音等效果。可保存预设，并随时与原声对比。 |
| **日常播放** | 查看最近播放和听歌统计，用全局快捷键开关桌面歌词，或设置播放器定时退出。 |
| **换机备份** | 一次导出音乐库、歌单、收藏、听歌记录、歌词和音效设置。换机时需另外复制音乐文件。 |

## 界面预览

| 播放详情与同步歌词 | 自定义背景与玻璃材质 |
| :---: | :---: |
| ![播放详情中的专辑封面、同步歌词与正在播放列表](https://github.com/user-attachments/assets/c44d3396-0306-469d-863b-7d7a565360fe) | ![自定义背景设置中的玻璃材质与透明度调节](https://github.com/user-attachments/assets/d0b5d043-d59c-436b-b654-80df12cfc9ab) |

<details>
<summary>查看透明歌词页与声音增强面板</summary>

<p align="center">
  <img src="https://github.com/user-attachments/assets/e77a7dd4-639f-44dc-846b-b43e7f535e9d" width="900" alt="自定义背景下的透明歌词页与播放列表">
</p>

<p align="center">
  <img src="https://github.com/user-attachments/assets/aee011d9-dbc1-4254-80cf-38414fb88ef8" width="900" alt="声音增强面板中的音效选项、预设与均衡器">
</p>

</details>

## 安装与上手

1. 打开 [最新正式版](https://github.com/Medo-bao/MedoMusic/releases/latest)，在 **Assets** 中下载 `MedoMusic-Setup-<版本>-x64.exe` 并运行。
2. 在设置中将常用的音乐文件夹加入扫描列表，或导入已有歌单。
3. 播放一首歌，点击底栏的封面打开播放详情。可使用歌词区的搜索按钮挑选歌词来源或校准歌词时间，也可在底栏打开桌面歌词。

## 从源码运行

在 Windows x64 上准备 Git 与 Node.js 22.12 或更新的 LTS 版本，打开 PowerShell。

~~~powershell
git clone https://github.com/Medo-bao/MedoMusic.git
Set-Location MedoMusic
npm.cmd ci
npm.cmd start
~~~

在本机运行项目测试或构建 Windows 安装包。

~~~powershell
npm.cmd test
npm.cmd run dist
~~~

构建会清理当前检出目录里的旧 `release/` 产物。新安装包位于 `release/`，解包程序位于 `release/win-unpacked/`。

## 版本与源码

`main` 存放正式版源码，`beta` 用于预览版。版本说明与 Windows 安装包见 [GitHub Releases](https://github.com/Medo-bao/MedoMusic/releases)。

<details>
<summary>下载 1.5.2 和 1.6.2 安装包对应的源码</summary>

这两个版本的原标签指向更早的源码。下表提供和已发布安装包逐文件核对过的源码。

| 版本 | 发布页 | 对应源码 |
| --- | --- | --- |
| 1.5.2 | [发布说明](https://github.com/Medo-bao/MedoMusic/releases/tag/v1.5.2) | [源码 ZIP](https://github.com/Medo-bao/MedoMusic/archive/9fb1db82b550d24dc3e33281efe0f4bc15dba4b0.zip) · [提交](https://github.com/Medo-bao/MedoMusic/commit/9fb1db82b550d24dc3e33281efe0f4bc15dba4b0) |
| 1.6.2 | [发布说明](https://github.com/Medo-bao/MedoMusic/releases/tag/v1.6.2) | [源码 ZIP](https://github.com/Medo-bao/MedoMusic/archive/da2ddf489d6b319c07c3e7c3bb5c50a81c1ad173.zip) · [提交](https://github.com/Medo-bao/MedoMusic/commit/da2ddf489d6b319c07c3e7c3bb5c50a81c1ad173) |

</details>

## 第三方许可与参考

歌词时间轴和兼容设计参考了 [Lyricify Lyrics Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)。声音增强模块移植自 [FxSound](https://github.com/fxsound2/fxsound-app) 的部分算法。

各组件的来源、适用许可与版权说明见 [第三方许可声明](./THIRD_PARTY_NOTICES.md)。
