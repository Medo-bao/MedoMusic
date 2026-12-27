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
| **同步歌词** | 默认开启逐字歌词。读取内嵌歌词和同名 `.lrc` 文件，缺少逐字时间戳时会联网查找。支持从 QQ 音乐、网易云音乐和 LRCLIB 手动挑选、预览和校准歌词。 |
| **机器补译（实验功能）** | 默认关闭。可在「设置 → 歌词」中开启，仅将歌词源缺少中文译文的原文行发送给 Google Translate。服务可能受网络或 IP 限制，失败时保留原文和已有译文。 |
| **外观与可读性** | 液态玻璃默认关闭，可调节面板透明度、模糊度、边缘折射和高光。使用自定义背景时，智能文字增强会按背景明暗调整字色。非播放歌词默认跟随智能文字增强，也可选择固定或自定义颜色。 |
| **桌面歌词** | 调整字体、渐变色和悬浮窗位置。锁定后可以穿透悬浮窗操作后方的应用，也可使用捕获模式在 OBS 中采集歌词窗口。 |
| **声音增强** | 可从「作者推荐」或「算法推荐」开始调音。10 段均衡器支持逐段调整中心频率、增益和 Q 值。可保存预设，在相近响度下对比原声或另一套预设。 |
| **日常播放** | 默认在播放时渐强、暂停时渐弱，可在「设置 → 声音」中关闭。支持听歌统计、全局快捷键和定时退出。 |
| **全库播放榜** | 在「最近播放」中点击「按播放次数排序」，查看全库累计播放次数前 100 首。只列出播放过的歌曲，次数相同时优先显示最近播放的歌曲。再次点击「全库播放榜」返回时间顺序。 |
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

在本机检查源码或构建 Windows 安装包。

~~~powershell
npm.cmd run check
npm.cmd run dist
~~~

构建会清理当前检出目录里的旧 `release/` 产物，并自动复用本地 `node_modules/electron/dist`（如不存在则回退 `.electron-dist`）以避免重复下载 Electron；如需指定其他分发目录，可传入 `--config.electronDist=<path>`。新安装包位于 `release/`，解包程序位于 `release/win-unpacked/`。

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

## 声音增强

播放器在设备采样率上处理声音。两套推荐预设共用一套处理算法，主增益均为 0 dB。动态增强会根据输入电平调节响度，可打开等响试听比较音色。

- **作者推荐**突出低频和空间感。4 kHz 保持 0 dB，8.6 kHz 提升 0.5 dB，16 kHz 提升 1.5 dB。
- **算法推荐**轻提 55 Hz 的低频和 1～1.7 kHz 的人声细节，不额外添加混响。6.6 kHz 降低 1 dB，16 kHz 提升 0.5 dB。

「环境」保留直达声和最早反射的方位，用左右独立的扩散器分散反射声。后段的八路延迟各自缓慢微调，低频和高频比中频衰减得更快。向右调节会增加反射声并延长尾音，调到 0 关闭混响。低音炮声道不参与混响。

「清晰度」先控制齿音附近的额外激励，再对混响和声场展宽后的声音进行动态去齿音。低档位的去齿音较轻，向右调节会提高衰减上限，实际衰减量取决于声音内容。检测器结合高频信号的可预测性和振幅分布，减少对持续复合乐音的衰减。左右声道分别检测，按同一幅度收敛高频。调至 0% 会关闭这两步，均衡器和其他音效仍按各自的设置运行。

从 1.8.0 升级时，未修改的「作者推荐」和「算法推荐」会自动更新。已保存的调音、自定义名称和临时调整都会保留。要重新使用出厂调音，可在声音增强面板选择「恢复内置预设」。

- 「低音」加强 90 Hz 附近的鼓点和贝斯。低音增强持续引起过载时，播放器平滑收回部分额外低音，给人声和伴奏留出余量。双声道开启 RMS 归一化后，如果归一化已消除过载，播放器会保留完整的低音增强。低音调至 0 即关闭。
- 「动态增强」提升较轻段落的响度。根据短期和长期能量变化，在强段持续时收回部分提升量。5.1 和 7.1 的低音炮声道不参与动态增益估算。滑杆调至 0 即关闭提升。
- **鼓点和峰值保护**。各声道独立限制采样峰值，目标为 −0.3 dBFS，前瞻约 0.75 毫秒，快速恢复时间常数约 10.18 毫秒。增强链末端用 8 倍插值检测采样点之间的波峰，真峰值保护目标为 −0.3 dBTP。播放器音量保持不变。
- **持续低频**。贝斯、底鼓和人声叠加时，限幅器根据近期反复出现的波峰和能量变化平滑调整衰减。单次鼓点快速恢复，持续过载时减少音量随每个低音周期起伏的现象。
- **左右声道**。只有一侧过载时，限幅器单独保护这一侧。两侧都持续过载时，播放器会在峰值安全范围内，适当恢复被压低更多的那一侧，减少声像偏移。关闭声音增强或直接对比原声时，原声保留自身峰值。
- 「声场展宽」加强两侧的中高频。高档位会适当减少中低频展宽，单声道、反相或偏向单侧的内容受到保护。
- 均衡器曲线显示主声道的十段频响。5.1 和 7.1 的低音炮声道只应用前两段。右上角可以在「频率」和「Q 值」之间切换。每段 Q 值可在 0.30 到 8.00 之间独立调整，数值越高，影响范围越窄。可以直接输入数值，也可以拖动滑杆，双击滑杆恢复该段的默认带宽。
- 在「输出调节」中调整主增益、声道平衡、归一化和音量均衡。点击面板外或按 Esc 收起。
- 「音量均衡」联动各主声道，平滑提升较轻的段落，强度为 0 时关闭。同时开启「动态增强」时，播放器根据均衡后的预计电平调节主声道的总增益。5.1 和 7.1 的低音炮声道跳过音量均衡，动态增强幅度不受均衡强度影响。
- 「归一化」默认关闭。开启后仅衰减超过目标 RMS 的双声道信号，目标可调范围为 −40 到 −1 dBFS。关闭后记住上次的目标，双击滑杆恢复 −18 dBFS。
- 「等响试听」可在当前调音和原声或已保存预设之间切换，自动衰减较响的一侧。关闭后可以听到实际的音量差异。

## 许可与分发范围

MedoMusic 自有代码采用 [MITNC-1.0](./LICENSE)（MIT + NO CLAUDE，标识符 `LicenseRef-MITNC-1.0`）。这是一份带有特定主体限制的源码可用许可。[许可原文](https://github.com/the-shop/mitnc/blob/main/versions/MITNC-1.0/LICENSE)列出了适用条件。

当前声音增强使用单一的 MedoMusic 自有引擎，涵盖[电平与等响试听](./src/sound-core.js)、[滤波与空间处理](./src/sound-effects.js)、[实时音频处理](./src/sound-worklet.js)及[预设参数](./src/sound-enhancement.js)。旧预设仅迁移数值和用户命名。历史版本和第三方内容保留各自的许可。

安装目录的 `resources/licenses/` 包含许可正文与第三方声明。

## 第三方许可与参考

歌词时间轴和兼容设计参考了 [Lyricify Lyrics Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)。

各组件的来源、适用许可与版权说明见 [第三方许可声明](./THIRD_PARTY_NOTICES.md)。
