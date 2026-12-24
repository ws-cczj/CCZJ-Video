# 功能关联索引

本页记录当前源码中的主要能力、共享所有者和需要联查的入口，供修改前确定影响范围。维护要求统一见 [AGENTS.md：关联影响与完整体验](../AGENTS.md#关联影响与完整体验)。表中“联查”包含直接调用、共享状态和同一用户流程，不表示每个文件都直接依赖同一个模块，也不表示这些路径已完成设备验收。

先按下表选主题，再从对应小节的真实入口和检索词追踪实际调用方；关键文件的导入、导出、事件、Key 和平台装配仍需检索。这里列出的是查找起点，不能将未列出的新消费者排除在修改范围之外。通用复用入口与维护命令见 [开发指南](development.md)，公开绑定及模块依赖可参考[现有架构画布生成入口](development.md#开发与检查)；本页补充设置、体验和状态之间的联系，不另建一套接口清单。

| 准备修改 | 首先联查 |
| --- | --- |
| 路由、弹窗、列表或图标动画 | [动效](#动效与过渡)、[导航与模式](#导航与模式)、[页面活动与异步工作](#页面活动与异步工作) |
| 主题、字号、密度、壁纸、语言 | [外观](#外观与布局)、[设置入口](#设置入口与分组)、[平台](#平台与原生能力)；阅读偏好另查[阅读](#小说漫画与阅读共享能力) |
| 播放、选集、倍速、全屏或弹幕 | [播放器](#播放器与播放偏好)、[短剧](#短剧)、[历史与收藏](#历史进度与收藏)、[缓存](#缓存与失效) |
| 章节、话次、换源、书架或阅读进度 | [阅读](#小说漫画与阅读共享能力)、[历史与收藏](#历史进度与收藏)、[来源与网络](#来源采集与网络) |
| 删除、修改来源，清库或导入数据 | [来源](#来源采集与网络)、[缓存](#缓存与失效)、[存储与恢复](#key存储与备份恢复)、[下载](#下载任务与文件输出) |
| 请求、事件、取消、性能或资源泄漏风险 | [页面活动](#页面活动与异步工作)、[平台](#平台与原生能力)、[诊断](#错误日志与诊断)，再查所属业务小节 |
| 扩展包、设置分组或第三方脚本 | [扩展包](#扩展包与动态入口)、[设置](#设置入口与分组)、[动效](#动效与过渡)、[存储与恢复](#key存储与备份恢复) |
| 更新、安装、文件选择或分享 | [更新](#更新与安装)、[平台](#平台与原生能力)、[页面活动](#页面活动与异步工作) |

## 动效与过渡

| 关系 | 当前入口与所有者 |
| --- | --- |
| 设置与参数 | [SettingsBasicGroup.vue](../frontend/src/views/settings/SettingsBasicGroup.vue) 提供不依赖扩展包启停的总开关，[MotionPanel.vue](../frontend/src/components/MotionPanel.vue) 提供参数；[stores/motion.ts](../frontend/src/stores/motion.ts) 负责加载、保存、回退及系统减少动态效果，消费者通过 `allows()` 判断是否播放，[motion/preferences.ts](../frontend/src/motion/preferences.ts) 定义参数、默认值与变量换算。 |
| 动态分组与样式 | [内置 motion-effects 包](../app/plugin/builtin/motion-effects/) 注册设置分组并提供样式；[plugins/registry.ts](../frontend/src/plugins/registry.ts)、[plugins/runtime.ts](../frontend/src/plugins/runtime.ts) 和 [stores/plugins.ts](../frontend/src/stores/plugins.ts) 关联加载与卸载。不能只在 Settings.vue 的内置分组中寻找动效页。 |
| 路由与设置页自身 | [DesktopVideoShell.vue](../frontend/src/modes/DesktopVideoShell.vue)、[MobileRouteStage.vue](../frontend/src/mobile/MobileRouteStage.vue)、[routeMotion.ts](../frontend/src/mobile/routeMotion.ts)、[route-motion.css](../frontend/src/mobile/route-motion.css)；小说／漫画壳层另见导航小节。[Settings.vue](../frontend/src/views/Settings.vue) 的分组导航使用动效规则，SettingsBasicGroup 不再叠加独立区块入场。 |
| 覆盖层与反馈 | [MotionTransition.vue](../frontend/src/components/ui/MotionTransition.vue)、[MotionList.vue](../frontend/src/components/ui/MotionList.vue)、[Modal.vue](../frontend/src/components/ui/Modal.vue)、[Select.vue](../frontend/src/components/ui/Select.vue)、[ReaderSheet.vue](../frontend/src/reading/ReaderSheet.vue)、[PlayerDialogFrame.vue](../frontend/src/player/views/PlayerDialogFrame.vue)、[CczjMobilePlayerDrawer.vue](../frontend/src/mobile/CczjMobilePlayerDrawer.vue)；反馈还需查 [Button.vue](../frontend/src/components/ui/Button.vue)、[Empty.vue](../frontend/src/components/ui/Empty.vue)、[Icon.vue](../frontend/src/components/Icon.vue)、[ErrorToastStack.vue](../frontend/src/components/ErrorToastStack.vue)。 |
| 非组件内的动态行为 | [animations.css](../frontend/src/styles/animations.css)、[BookCarousel.vue](../frontend/src/components/BookCarousel.vue)、[BackToTop.vue](../frontend/src/components/BackToTop.vue)、[restoreScroll.ts](../frontend/src/modes/restoreScroll.ts)，以及下文的短剧翻页、小说翻页与播放器媒体状态。 |
| 弹幕源管理 | [DanmakuSources.vue](../frontend/src/views/DanmakuSources.vue) 装配 [DanmakuSourcePreview.vue](../frontend/src/player/danmaku/DanmakuSourcePreview.vue)。预览独立轮换两条轨道，悬停或聚焦暂停当前条，点赞反馈保存在当前页。通过 `allows('feedback')` 和 `useViewActivity` 核对减少动效、手动暂停、后台与路由离场。与 [MotionPanel.vue](../frontend/src/components/MotionPanel.vue) 共用 [ToggleSwitch.vue](../frontend/src/components/ui/ToggleSwitch.vue)，来源图标通过 [来源目录](../frontend/src/constants/danmakuSources.ts) 映射至 Icon。 |

[MotionPanel.vue](../frontend/src/components/MotionPanel.vue) 复用 routeTransition／路由 CSS、公共 Modal、CczjMobilePlayerDrawer，以及 themeReveal 的具名局部快照。局部主题预览不写入 themeID 或 themeCustoms；离场关闭弹层并释放快照。`reduceMotion`／`durations` 扩展已有 motionOptions，联查 store 的读取、串行保存、回滚、reset，以及页面、阅读翻页、覆盖层和纯 CSS 消费者。旧 style／speed／intensity 保持读取，不再展示抽象选项；显式场景时长优先。

桌面侧栏与切页共同读取 [videoNavigation.ts](../frontend/src/modes/videoNavigation.ts) 的实际顺序，动态扩展入口一起参与方向计算。桌面同级切页使用 `--cczj-motion-section`，设置分组使用 `--cczj-motion-group`。详情与播放的层级切换使用 `--cczj-motion-slow` 与标准缓动。主题揭示单独消费 `--cczj-motion-reveal`。修改时联查基础 CSS、内置包、motionVariables、durations、旧偏好恢复、重置、动效预览及用户／系统减少动态效果。

移动路由由 MobileRouteStage 直接移动实际页面，加载状态由页面自身拥有；不在切页期间隐藏整页换成通用骨架，也不在落位后再播放一轮内容入场。只给完成或中断过入场动画的元素设置 data-route-entered，防止缓存页回挂时重播。后续新增节点仍可按动效设置入场。routeVisualMotionKey 同步点击、滑动和返回过渡，RemoteImage 在移动中避免二次淡入。router/index.ts 在 nextTick 后安排首帧恢复滚动，Recent 复访在过渡结束后刷新已有列表。次级页面的页头和正文共用顶部渐变（播放页保留媒体表面）。`useBackdropSystemBars` 在路由提交、旧媒体清理之前保存颜色交接起点；过渡期间不反复重采样主题；拖动直接消费手势进度，自动落位不逐帧读取布局或动画树；同深浅表面拖动复用上一次栏色，只有视频壁纸实际就绪时才移动多屏背景。[useTabSwipe](../frontend/src/mobile/useTabSwipe.ts) 在确认横向意图后检查对话框和滚动祖先。底栏用 WAAPI 运行，原生栏色向 MainActivity 的 `animateSystemBarColors` 交付目标、过渡时长和曲线，ValueAnimator 在 UI 线程运行。联查取消／新目标／销毁的直接设置栏色、旧宿主回退和系统栏对比度。底栏文字和搜索按钮颜色随动效令牌过渡；手机主标签的下一次点击导航等待当前滑动结束，等待中的旧目标被较新请求替换，手势提交不等待自身；离场释放守卫和有界等待。收藏、搜索、移动历史页已有列表的返回刷新和移动采集源自动巡检复用 sceneTasks，在路由落位后执行，取消隐藏页面待执行任务；入场动画仅在 animationstart 登记对象，离场完成已登记对象，缓存返回不扫描子树。视频底栏绝对定位并由 CczjMobileNavigation 的 ResizeObserver 发布实际高度；主标签场景始终预留该高度，次级页占满舞台，底栏挂载／卸载不再拉伸离场页。观察器随底栏卸载释放，保留舞台高度供缓存场景恢复。联查首次进入、缓存返回、短剧离场、拖动取消、关闭动效和页面加载失败；模拟器录屏只证明对应操作，不代替真机性能验收。

桌面同级页面按入口顺序纵向移动，默认使用 `--cczj-motion-section` 的 800ms；详情与桌面播放使用原有层级过渡，设置分组有独立时长。播放场景固定覆盖窗口，舞台和视口保留全屏所需的几何。联查动作设置、实际入口顺序和系统减少动态效果。

联查重点：设置入口可见性、包启停、参数与文案、关闭／减少动态效果、旧页面与目标页面并存、父级 `v-if` 是否提前销毁退出动画、预览是否错误启动业务工作、手势取消和重复操作后的收尾。桌面视频从首页进入详情、从详情返回等层级滑动中，后页跟随前页边界裁切，透明卡片只透出固定壁纸。侧栏同级推移、全屏播放覆盖和移动端手势沿各自的过渡。改变路由动画时同时检查设置页与阅读／播放覆盖层。

Modal 退出由自身稳定过渡持有；ReaderSheet 则由 NovelBook、NovelReader、ComicReader 调用方的 `MotionTransition preset="sheet"` 持有。焦点／返回键所有权共用 [useOverlayFocus.ts](../frontend/src/composables/useOverlayFocus.ts)，修改覆盖层结构时同时检查该监听栈的注册、退出和清理。当前行为见[界面动效与设置](development.md#界面动效与设置)。

检索词：`useMotionStore`、`allows`、`MOTION_PACK_ID`、`--cczj-motion-`、`data-motion-`、`prefers-reduced-motion`、`MotionTransition`、`routeVisualMotionKey`、`animate(`、`requestAnimationFrame`、`@keyframes`。仅搜索组件名会遗漏 CSS 和直接控制的动画。

## 外观与布局

桌面窗口轮廓由 [appearance_windows.go](../app/window/appearance_windows.go) 的 InstallRoundedCorners 持有，通过 [app.go](../app.go) 装配；Windows 11 用 DWM，Windows 10 用 DPI 感知的窗口区域，句柄转交和失败释放由该模块负责。[App.vue](../frontend/src/App.vue) 仅绘制 8 DIP 高光，[TitleBar.vue](../frontend/src/components/TitleBar.vue) 使用根应用图标并同步最大化状态。联查调整尺寸、DPI、最大化、恢复、系统全屏与固定播放覆盖层；手机与非 Windows 壳层不调用 Windows 几何 API。旧系统的 API 回退与安装包最低运行要求分开维护，当前 Go/Wails/WebView2 组合不支持 Win8；兼容边界见开发指南。

`app.go` 在桌面实际退出时撤销延迟缩放回调，关闭到托盘的窗口仍可恢复。[lifecycle.go](../app/service/lifecycle.go) 排空任务后通过 [Closers](../app/lifecycle/closers.go) 按注册逆序释放资源；独立宿主资源的关闭错误与 SQLite 关闭分开处理。由 [sqlite.go](../app/db/sqlite.go) 先关闭只读池，再截断 WAL；数据库工作仍未排空时尝试有限时的被动检查点。联查正常退出、启动回滚与更新前的宿主关闭。

| 关系 | 当前入口与所有者 |
| --- | --- |
| 主题选择、编辑与保存 | [SettingsThemeGroup.vue](../frontend/src/views/settings/SettingsThemeGroup.vue) → [ThemeEditorModal.vue](../frontend/src/views/settings/ThemeEditorModal.vue)／[stores/theme.ts](../frontend/src/stores/theme.ts) → [settingsQueue.ts](../frontend/src/api/settingsQueue.ts)；点击揭示由 [themeReveal.ts](../frontend/src/motion/themeReveal.ts) 持有临时过渡，选择卡片直接展示主题，编辑器实时作用于当前界面。编辑器即时预览、取消恢复、正式保存及失败重试需一起追踪；选择主题不插入瞬时保存文字，失败和重试保留。Android无ViewTransition时由themeReveal经api/themeReveal、WailsJSBridge与CczjThemeReveal完成原生快照圆形揭示与释放；扩散支持和减少动态效果独立于配色风格。 |
| 启动与宿主背景 | [main.ts](../frontend/src/main.ts)、[index.html](../frontend/index.html)、[bootAppearance.ts](../frontend/src/platform/bootAppearance.ts)、[backdropSystemBars.ts](../frontend/src/platform/backdropSystemBars.ts)、[readingSystemBars.ts](../frontend/src/platform/readingSystemBars.ts)；模式切换会准备下一模式的启动底色。 |
| 字号、字体、密度与内容布局 | [SettingsBasicGroup.vue](../frontend/src/views/settings/SettingsBasicGroup.vue)、[typography.ts](../frontend/src/platform/typography.ts)、[stores/layout.ts](../frontend/src/stores/layout.ts)；联查 [VideoCard.vue](../frontend/src/components/VideoCard.vue)、[VirtualVideoGrid.vue](../frontend/src/components/VirtualVideoGrid.vue)、[Home.vue](../frontend/src/views/Home.vue)、[Search.vue](../frontend/src/views/Search.vue)、[Favorites.vue](../frontend/src/views/Favorites.vue) 及短剧剧场。 |
| 公共视觉与语言 | [cczj-utilities.css](../frontend/src/styles/cczj-utilities.css)、[App.vue](../frontend/src/App.vue)、[公共 UI](../frontend/src/components/ui/)、[locales/index.ts](../frontend/src/locales/index.ts)、[zh-CN.ts](../frontend/src/locales/zh-CN.ts)、[en.ts](../frontend/src/locales/en.ts)；样式边界见 [CCZJ 样式复用](cczj-styles.md)。 |

`minimal` 预设使用独立黑白灰TINT_MINIMAL，应用背景、按钮与强调色均区别于绿色；仍保留旧自定义覆盖。紧凑回顶部复用MotionTransition slide-up，overlays关闭／减少动效时不播放，桌面禁用该额外过渡保留藤蔓；视频、小说／漫画页和目录共用。Android缺少ViewTransition时通过原生快照圆孔揭示，前后端身份握手、视觉提交确认、4秒超时与取消清理统一；MotionPanel只覆盖局部预览，无桥接才颜色渐变。移动壳层继续沿用既有画布、顶部渐变、控件、导航和壁纸遮罩，仅卡片适度混入画布色，壁纸默认78%不透明，自定义沿contentAlpha保留68%–94%边界。主题外观分组外层单独透明化，样本卡保留示例色，点击从卡片外缘揭示画布；不为此改变其他页面渐变。播放器及阅读表面保留独立归属。简约启动图明确映射grey并灰度呈现。

颜色计算由 [colors.ts](../frontend/src/utils/colors.ts) 提供有界 OKLCH 色阶、sRGB 输出和对比检查，规则与角色归属在 theme store。普通主题染色表面与独立简约预设、主要／次要操作、选择和选集状态分别定义；公共 Button／Tag／Modal、导航、Detail、PlayerInformationPanel 与播放选集抽屉消费相应角色。桌面黑底侧栏使用 viewing 角色，移动页内侧栏使用应用主题、媒体功能抽屉使用固定观看配色；画面控件、小说／漫画与短剧保持显式场景配色。`readableForeground` 为强调及状态文字按实际已知底色配对，透明表面不扫描壁纸。

编辑器的基础与高级配色共用 theme store，`roleColors` 和 `colorVersion:2` 沿既有 `theme_customs` JSON 保存／备份／恢复，没有新增 Key；加载只接受已知角色的有效色值。旧标签与选集底色仍可读，编辑时固定原选集颜色再分离，取消不回写；复制保持完整角色。预览保留原预设 tint 身份，临时身份不进入正式保存。生成默认保留手动颜色，显式替换与逐角色恢复有真实行为；联查预设／自定义／扩展包、图片取色、暗色切换、取消、保存失败及重试。btnMin／btnHide 保留窗口动作兼容角色。

图片主题的点击与拖放导入由 ThemeEditorModal 的同一入口持有，图片区声明 Wails `data-file-drop-target` 并停止 DOM drop 冒泡；扩展包监听只查询自身 `.ext-card`。[themeImage.ts](../frontend/src/utils/themeImage.ts) 持有可终止 worker，[themeImage.worker.ts](../frontend/src/utils/themeImage.worker.ts) 校验原图并做无损 PNG 裁剪（原文件／裁剪文件各 32 MiB、8000 万像素、30 秒超时），未裁剪时原始文件字节保持不变，不缩放或重编码。图片预览右上角提供编辑／裁剪／移除，加载与保存反馈复用 Spinner 和 Button。已删除数据库、压缩规则等界面说明及对应中英文键。[ThemeImageCrop.vue](../frontend/src/views/settings/ThemeImageCrop.vue) 使用独立 Modal，桌面左图右数值、窄屏上下排列；默认居中 16:9 选区，像素数值、框内拖动和八方向缩放共用边界约束。最小边以 128 原图像素和 88 显示像素共同约束，小图以自身边长为限；底层 worker 复核像素下限，不裁到图外、不缩放像素。长图按宽度显示并在左侧滚动，拖动临近边缘可滚动，选区随 ResizeObserver 更新，取消指针恢复本次拖动前位置，退出释放捕获与观察器。裁剪后 `backgroundOriginal` 保存原图，重新打开仍可重裁或还原。取消／关闭／卸载释放运行时资源，不删除正式保存的原图。取色清理非手动的高级角色覆盖，保留手动设置；保存失败保留预览和稳定身份。[themeWallpaper.ts](../frontend/src/platform/themeWallpaper.ts) 随 theme store 持有当前背景和一个候选背景：读取原图字节后，worker 输出桌面最长边 2048px、移动端 1440px 的显示版，解码短 Blob URL 后提交 CSS。尺寸合适的图片保留原字节及动画，超出尺寸的动图显示首帧。仅能由浏览器直接加载的跨源旧壁纸沿用原 URL；矢量图和缺少 worker 离屏画布的 WebView 沿用原图显示。替换取消在途工作、拒绝迟到结果，失败保留旧背景并允许保存重试；清除／退出／HMR 撤销对象 URL，不将 Blob URL 写入数据库。取消编辑可直接复用仍在显示的原背景。保存等待背景准备完成再提交，临时预览卡片不进入正式卡片列表；浅／深色分组的预设和自定义卡片共用背景加载状态，失败时点击当前卡片重试。编辑复制不序列化整份图片。

主题 JSON 沿 `theme_customs` 保存到应用数据目录 `cczj_video.db`。[setting_codec.go](../app/db/setting_codec.go) 仅在单张原图或无损裁剪文件达到 1 MiB、且含版本头的压缩结果至少节省 5% 时，对主题 JSON 使用 GZIP 二进制封装；大小判断排除 data URL 头与 base64 膨胀，多张小图合计不触发。上限为解压后的 60 MiB。全部小于门槛或收益不足时保留原文，旧明文可直接读取，不做清库或全库迁移。读取检查 GZIP 完整性及展开上限；写入／批量写入／备份事务共用编码，GetSetting／备份快照／迁移归档读取共用解码。便携备份仍输出原 JSON，原图数据随备份往返；旧程序直接打开采用新封装的数据库不能解码，应使用便携备份交换。已被旧版本有损保存的数据无法补回细节，需要重新导入原文件。

开屏配色由 [splashAppearance.ts](../frontend/src/platform/splashAppearance.ts) 按主题身份／实际主色确定稳定资源键，自定义覆盖不再沿用原预设色。保存自定义主题写入 `splashKey`；正式切换依次保存 `theme_splash_v1`（主题 ID＋资源键）与 theme ID，元数据不匹配或损坏时在显示前按恢复的主题推导，不在动画中重新取色。预览和取消不提交开屏键；App 的启动底色缓存也跳过预览与待提交／失败写入。main.ts 允许主题恢复与挂载后的开屏并行，store 合并重复 load；[SplashScreen.vue](../frontend/src/components/SplashScreen.vue) 等恢复完成后一次选图，同时等待 themeWallpaper 准备并复用已解码的短 URL，正常离场等背景准备完成，失败可离场，总等待仍为 2200ms。开屏图、监听和计时器随退出／卸载释放。壁纸准备由 themeWallpaper 记录固定阶段与时长。小说／漫画保留模式图标；Android 原生启动记录同步允许 `frontend_wallpaper_decode`。原图解码与无损裁剪仍会产生临时内存，显示尺寸仅约束常驻位图；桌面大 PNG、Android 低内存／切后台／返回、保存失败重试、备份恢复、裁剪还原与冷启动仍待用户验收。

主题卡片通过 [themeImage.worker.ts](../frontend/src/utils/themeImage.worker.ts) 生成最长边 320px 的预览图。在 Settings 切换分组、路由离场、图片替换和卸载时终止未完成的工作并撤销不再显示的预览 URL。编辑预览和取色消费当前壁纸对象 URL；关闭编辑器或离开分组／路由时释放草稿图片引用。裁剪时按原图像素处理。桌面侧栏在当前主题壁纸上使用原有透明磨砂，来源管理读取自己的主题角色。

联查重点：主题揭示的能力检测与中断、预览与保存失败、取消编辑、冷启动与切模式底色、系统栏、壁纸对比度、长文本与字号重排、列表高度与滚动恢复。小说／漫画有独立阅读偏好，不把应用主题与阅读背景、应用字号与正文排版混为一套设置。

检索词：`useThemeStore`、`useLayoutStore`、`applyFontSize`、`applyFontFamily`、`__preview__`、`bootBackground`、`useBackdropSystemBars`、`createReadingSystemBars`、`setLocale`。

## 设置入口与分组

- 视频设置入口在 [Settings.vue](../frontend/src/views/Settings.vue)，内置内容在 [views/settings](../frontend/src/views/settings/)；移动设置分组的路由处理还涉及 [settingsNavigation.ts](../frontend/src/mobile/settingsNavigation.ts)。小说／漫画分别由 [NovelSettings.vue](../frontend/src/novel/views/NovelSettings.vue)、[ComicSettings.vue](../frontend/src/comic/views/ComicSettings.vue) 提供偏好入口；阅读中的面板另见阅读小节。
- 动态设置来自 [pluginSettingsTabs 与 RESERVED_SETTINGS_IDS](../frontend/src/plugins/registry.ts)；内置日志、诊断和动效分组还要查 [app/plugin/builtin](../app/plugin/builtin/)。日志／诊断面板宿主由 [builtinPanels.ts](../frontend/src/plugins/builtinPanels.ts) 选择，不只检查桌面组件。
- 旧版弹幕字体下载文件由 [installedresources.Service](../app/installedresources/service.go) 管理。[installed_resources.go](../app/service/installed_resources.go) 保留宿主请求和取消，[assets.go](../app/service/assets.go) 保留已验证的兼容读取。设置 [SettingsDataPreferences.vue](../frontend/src/views/settings/SettingsDataPreferences.vue) 通过 [InstalledResources.vue](../frontend/src/resources/InstalledResources.vue)／[resources/store.ts](../frontend/src/resources/store.ts) 查看和删除旧文件。联查已有文件、删除失败、取消后重新读取及无旧文件时隐藏入口。内置字体选择独立归 [typeface.ts](../frontend/src/player/danmaku/typeface.ts)。清理与路径见[旧版下载资源](development.md#安装资源)。
- 设置写入沿实际所有者追踪：主题、收藏夹、播放偏好、弹幕、短剧推荐和日常诊断开关使用 [settingsQueue.ts](../frontend/src/api/settingsQueue.ts)。队列按键保留最新待写值，同步结束本轮写入后再接收下一批，失败保留待重试值。动效有自己的串行保存和回退，阅读使用 [reading/persistence.ts](../frontend/src/reading/persistence.ts)。公共设置出口是 [facade_settings.go](../app/service/facade_settings.go) → [settings.Service](../app/settings/service.go)；部分 Key 还会触发模式切换或网络策略生效，不能把所有设置当作无副作用字符串写入。

手机设置索引保留分组搜索，桌面从分组导航直接开始；搜索、桌面分组滚动位置和切换方向由 Settings.vue 管理；组名／说明来自现有元数据，动态分组被移除时清理其位置记录。它不检索所有字段，扩展搜索范围时应继续使用实际设置定义。`styles/views/settings.css` 的桌面网格排除 `cczj-mobile-settings`，手机根节点独立使用全宽块布局，避免懒加载样式顺序将索引压入隐式网格列。

手机主题编辑入口在右侧并与 BackToTop 垂直错位；[CczjMobileEditActions.vue](../frontend/src/mobile/CczjMobileEditActions.vue) 的取消／完成也在左侧，共用于首页续播、视频历史／收藏、小说书架和漫画书库。[Search.vue](../frontend/src/views/Search.vue) 在 `CCZJ.Settings.searchHistory` 中保留最近 10 个不同关键词，读入时过滤无效值并收敛容量。桌面和手机按标签实际宽度折叠到两行，溢出时在第二行保留「更多」的位置，展开后可收起。页面可见期间观察容器与标签宽度，离场解除观察。搜索历史单独消费 useHoldToEdit 的 dismissOnOutside／onEnter 选项：长按仅当前气泡显示右上角绝对定位红底圆形删除按钮（18px圆底、10px图标、44px触摸区），点击直接删除，点外侧或Escape／返回收起；不装配确认／取消浮栏，不为角标预留文字或页面空间。其他编辑入口继续原行为。位置规则在 `styles/mobile/settings.css` 与 `mobile/route-motion.css`，联查页面场景的固定定位包含块、安全区及底栏占位。

联查重点：分组 ID、保留 ID、排序、入口文案、移动 query、保留挂载的面板、滚动位置、加载与保存状态、重试和重置。新增控件需追到实际生效处；调整偏好结构需反向寻找所有快捷入口。

检索词：`GROUPS`、`pluginSettingsTabs`、`RESERVED_SETTINGS_IDS`、`settingsTab`、`query.group`、`createSettingsQueue` 及具体 `CCZJ.Settings` 字段。

## 导航与模式

- 路由定义、模式守卫和返回滚动在 [router/index.ts](../frontend/src/router/index.ts)；模式识别在 [definitions.ts](../frontend/src/modes/definitions.ts)，切换入口及流程在 [ApplicationModeSwitch.vue](../frontend/src/modes/ApplicationModeSwitch.vue)、[applicationMode.ts](../frontend/src/modes/applicationMode.ts)。
- 壳层联查 [App.vue](../frontend/src/App.vue)、[VideoModeShell.vue](../frontend/src/modes/VideoModeShell.vue)、[DesktopVideoShell.vue](../frontend/src/modes/DesktopVideoShell.vue)、[CczjMobileShell.vue](../frontend/src/mobile/CczjMobileShell.vue)、[NovelShell.vue](../frontend/src/novel/NovelShell.vue)、[ComicShell.vue](../frontend/src/comic/ComicShell.vue)；侧栏／底栏在 [Sidebar.vue](../frontend/src/components/Sidebar.vue)、[CczjMobileNavigation.vue](../frontend/src/mobile/CczjMobileNavigation.vue)。App 持有三种模式共用的切换／恢复 Modal，确认期间仍由原确认框持有焦点。
- 桌面与移动页面缓存、视觉层、预览与已提交状态由 [MobileRouteStage.vue](../frontend/src/mobile/MobileRouteStage.vue) 共用，关系判定在 [routeMotion.ts](../frontend/src/mobile/routeMotion.ts)；手势、快照和滚动联查 [useTabSwipe.ts](../frontend/src/mobile/useTabSwipe.ts)、[modeSessions.ts](../frontend/src/modes/modeSessions.ts)、[sessionRuntime.ts](../frontend/src/modes/sessionRuntime.ts)、[restoreScroll.ts](../frontend/src/modes/restoreScroll.ts)。后端模式任务在 [application_mode.go](../app/service/application_mode.go)，应用退出顺序在 [lifecycle.go](../app/service/lifecycle.go)。
- `GetApplicationModeStatus` 报告当前所有者的 ready／switching／draining／stopping；`modeChangeMu` 串行化切换和恢复，`modeSwitchMu` 只在准入、预收尾和提交阶段隔离请求。超时保留旧组，`Group.Done` 确认排空后由宿主拥有的 `mode-recovery` 恢复原模式；`requests.go` 对已关闭的准入返回 `MODE_FINISHING`，图片／媒体端点返回 503。重试可继续等待旧组；显式返回当前模式也遵守排空约束。联查诊断录制、下载手动恢复、投屏撤销、阅读源维护及退出取消。
- 阅读模式切换前复用 [reading/persistence.ts](../frontend/src/reading/persistence.ts) 经小说／漫画 store 的 `flush` 保存待写进度和偏好，失败保留当前文档及重试入口。前端将已挂载模式与已提交的重载目标分别保存；丢失写入回执后查询实际模式，重载失败只重试该目标。文档导航等待 pagehide 并限时反馈，目标壳层异步导入失败也进入重载重试；模式 store 用 requestScope 释放在途订阅及迟到结果。独立 query 保证禁用会话存储时同模式恢复仍会重新加载，会话快照格式及来源身份保持原契约。

联查重点：直接链接、旧别名、模式恢复、设置子分组、返回栈、预览与已提交页面、切模式后的后台任务和下载。不能只改路由表而遗漏底栏、主标签集合 `primaryTabs`、快照身份和业务路径构造函数。

桌面壁纸由 [App.vue](../frontend/src/App.vue) 的应用根部固定层绘制。进入桌面短剧观看时卸载这层，标题栏和客户区的缩放预留边同步采用短剧底色。DesktopVideoShell 的普通场景透出底层画布，播放场景及 [player.css](../frontend/src/styles/components/player.css) 保留全屏尺寸和包含规则。手机继续由 [route-motion.css](../frontend/src/mobile/route-motion.css) 管理手势画布，阅读模式沿用独立底色。

首页首屏完成后的详情模块预载复用 [videoViews.ts](../frontend/src/modes/videoViews.ts) 与路由的同一个加载入口，不发起业务或媒体请求；Home 可见性与卸载取消空闲调度。诊断启动快照的 ui_build 与版本号一起核对实际运行构建，不能只按 2.5.0 判断安装内容。

检索词：实际路由字符串、`routeMode`、`modeHome`、`routeScreenKey`、`routeTransition`、`primaryTabs`、`modeSessions`、`routeWorkActivityKey`、`getDetailPath`、`getPlayerPath`。

## 页面活动与异步工作

- 视图活跃范围在 [useViewActivity.ts](../frontend/src/composables/useViewActivity.ts)，请求与迟到结果在 [requestScope.ts](../frontend/src/api/requestScope.ts)、[useGeneration.ts](../frontend/src/composables/useGeneration.ts)；事件订阅／合并在 [events.ts](../frontend/src/api/events.ts)、[eventPipeline.ts](../frontend/src/api/eventPipeline.ts)，正常解绑由订阅所有者调用，入口负责幂等、初始化失败及 HMR 清理。可见预览与已提交页面的工作权限不同；多消费者共享监听不属于首个组件。
- 前端请求继续查 [requestChain.ts](../frontend/src/api/requestChain.ts)、[requestPipelines.ts](../frontend/src/api/requestPipelines.ts)、[requestPolicies.json](../frontend/src/api/requestPolicies.json)、[network/requestPolicy.ts](../frontend/src/network/requestPolicy.ts)；后端由 [requests.go](../app/service/requests.go)、[operation](../app/operation/)、[lifecycle](../app/lifecycle/) 接到领域 I/O。宿主长请求使用 `runHostRequest`，不是所有请求都属于当前模式。
- 图片准备还涉及 [RemoteImage.vue](../frontend/src/components/RemoteImage.vue)、[imageVisibility.ts](../frontend/src/utils/imageVisibility.ts)；媒体、轮播、轮询和诊断具有各自所有者。后台并发继续查 [parallel](../app/parallel/)、[workflight](../app/workflight/)、[netbudget](../app/netbudget/)。

联查重点：创建、激活、停用、后台、销毁和 HMR；共享请求最后订阅者退出后的取消；停止定时器、帧、Observer 和事件订阅；清空后迟到写回。沿创建者和释放函数追踪，不能仅凭存在 `onUnmounted` 判定整个能力已释放。

回顶部的 compact 呈现不读取桌面藤蔓高度，也不注册只用于藤蔓的 resize 监听；桌面非 compact 保留测量、用户打断滚动及动画释放。相关消费者为 VideoModeShell、NovelShell、ComicSeries 及阅读目录面板中的 BackToTop。

检索词：`useViewActivity`、`committed`、`createRequestScope`、`onBackendEvent`、`onActivated`、`onDeactivated`、`onScopeDispose`、具体事件名、`runHostRequest`、`runRequest`。详细语义见[请求通道](request-pipelines.md)。

## 视频目录详情与搜索

- 列表入口在 [Home.vue](../frontend/src/views/Home.vue)、[Search.vue](../frontend/src/views/Search.vue)、[Recent.vue](../frontend/src/views/Recent.vue)，共享 [useVideoList.ts](../frontend/src/composables/useVideoList.ts)、[stores/video.ts](../frontend/src/stores/video.ts)、[VideoCard.vue](../frontend/src/components/VideoCard.vue) 与虚拟网格；[ShortDramaTheatre.vue](../frontend/src/player/shortDrama/ShortDramaTheatre.vue) 也是列表消费者。
- [VirtualGrid.vue](../frontend/src/components/VirtualGrid.vue) 滚动按帧合并，仅窗口、焦点行、数据或尺寸变化时重新测量卡片。组件拥有可见行、缓冲行、行高测量、焦点保留、跨虚拟边界 Tab、当前项定位和滚动恢复；[VirtualVideoGrid.vue](../frontend/src/components/VirtualVideoGrid.vue) 保留视频卡片适配，详情、播放侧栏与播放抽屉直接消费同一网格。滚动和 ResizeObserver 合并到单帧测量，隐藏／销毁解绑；长标题和字号变化按实测行高更新。网格通过 CSS 变量发布当前实测行高与行间距；详情选集按内容自然收缩、至少一行高度、最多三行后独立滚动，不为少量集数保留固定大空白。短剧选集已有每组20集的边界，保持分组语义。
- 详情由 [Detail.vue](../frontend/src/views/Detail.vue)、[api/video.ts](../frontend/src/api/video.ts) → [facade_video.go](../app/service/facade_video.go) → [media](../app/media/)／[detail.Service](../app/detail/service.go) 获取；播放器和短剧也消费详情与线路，不能只检查详情页。
- Search 的 `toggleSourceSearchMode` 同时取消旧请求、清空两种结果及完成标记；已有搜索词和已执行记录时立即通过 `doSearch` 执行目标模式。空提示分别受模式、完成、加载及错误状态约束，请求失败提供原模式重试。切源、改词、离场及返回仍由既有请求身份和页面活动管理。
- 源站预览由 `SearchSourceRequest` → [source.SearchContext](../app/source/search.go) → [FetchSearchPreview](../app/collect/search.go) 执行，通过 `search:progress` 按请求身份交付阶段和详情计数。普通源保留远端分页。有限或空的远端结果通过 `SearchSourceCatalog` → [SearchCatalogTitlePage](../app/db/catalog_title_search.go) 衔接同一源已经采集的目录。远端和目录共享[标题匹配](../app/textvariant/title_search.go)，按原源 ID 去重后每页显示最多 20 条。结果网格复用首页的 `gridStyle` 和移动列数规则。手机版沿用保存选择栏。`ImportSourceVideos` 保存选中项或当前可见页。联查分类过滤、跨页选择、视口调整、切源与返回。
- 来源与分类筛选联查 [stores/source.ts](../frontend/src/stores/source.ts)、[Sources.vue](../frontend/src/views/Sources.vue)、[VideoTypes.vue](../frontend/src/views/VideoTypes.vue)。首页和最近更新共享 [video.ts](../frontend/src/stores/video.ts) 的分类请求，年份和地区单独加载。换源清除旧条件并取消旧请求，隐藏期间仅重置，回访读取当前源。榜单、相似推荐、评论和补全继续查 [facade_douban.go](../app/service/facade_douban.go)、[douban](../app/douban/)。删除／回收还涉及 [RecycleBin.vue](../frontend/src/views/RecycleBin.vue)；身份人工合并入口在 [VideoDiagnosticsPanel.vue](../frontend/src/components/VideoDiagnosticsPanel.vue)，需沿 `MergeGlobalVideoIdentities` 检查目录、收藏、历史引用及失效通知。

XML 详情兼容由 [FetchVideoDetailWithStrategy](../app/collect/fetcher.go) 拥有：标准 CMS 的 `ac=detail` 返回 XML 元数据且没有目标播放地址时，使用原 ID 参数和额外参数补一次 `ac=videolist`，仍严格核对返回身份；JSON、声明式响应和自定义动作保持原契约。普通详情、短剧、播放及线路探测经同一入口。

联查重点：来源身份、分类映射、分页游标、刷新与旧结果回写、详情到播放／下载、删除后的已打开列表、收藏／历史里的引用。榜单原始正文和基于本地目录的派生匹配缓存不是同一份数据。

检索词：`GetVideoList`、`GetVideoDetail`、`FindSourcesByGlobalId`、`short_drama`、`DeleteVideo`、`source_key`、`global_id`、`PublishCatalogChange`。

## 播放器与播放偏好

- [HLS 代理](../app/proxy/hls.go) 为共享播放入口、投屏和原生桥接处理播放列表与媒体流的等待时限，联查 Range 重试、后缀缺失的列表、慢速持续传输和退出取消。[useVideoQuality.ts](../frontend/src/player/useVideoQuality.ts) 管理画质偏好、降级和上下文恢复，桌面／移动画质菜单及视频信息消费实际处理状态。[VideoPlayer.vue](../frontend/src/components/VideoPlayer.vue) 的画面尺寸和适配变化触发 [影视增强](../frontend/src/utils/filmUpscaler.ts) 重新选择超分或锐化，并同步扩展着色器输出和对比分界线。[动画模型](../frontend/src/utils/anime4kModels.ts) 管理各档特征依赖及纹理复用。换集释放当前管线，下一条媒体按已存档位重新评估。
- 桌面和移动共用 [PlaybackRouteList.vue](../frontend/src/player/views/PlaybackRouteList.vue) 的清晰度标签、线路选择和当前状态。手动探测仍由 useSourceCatalog 负责，已发布的 `SpeedTestPlayLines` 绑定保留兼容。

移动媒体功能面板由 `CczjMobilePlayerChrome → CczjMobilePlayerDrawer → mobile/player/presentation.css` 管理布局，`player/controlPalette.css` 的 `cczj-player-dark-controls` 统一抽屉、投屏遥控、弹幕及桌面播放器设置的深色控件变量；Select／NumberField／Button／Segment 的选中、焦点、输入和按钮阴影均不继承应用强调色，弹幕只覆盖自身蓝色强调通道。倍速、线路、选集、投屏与更多设置不继承应用主题。面板的背景／文字／次要按钮／选中／进度角色在局部作用域定义，底部和全屏侧向布局共用，页内简介与侧栏仍属于应用主题。选集百分比绝对定位右上角，按钮对称内边距、内容居中，不为百分比预留排版空间；保留底部进度条和至少44px触摸目标，排序与关闭使用紧凑文字／图标。抽屉遮罩点击停止冒泡，close恢复控制栏；直接点击视频时优先关闭已打开面板并取消待处理单击，之后新的点击才切换控制栏。取消、系统返回、倍速选择和换集共用close；原焦点归还与控件自动隐藏计时保留。桌面普通播放的画面与暂停图标共用 `onDesktopClick`，在 300 ms 内接到双击时取消待执行单击，由 `onDesktopDoubleClick` 切换全屏。控制栏播放按钮和暂停图标的键盘激活立即响应。 续播／切集由当前媒体完成定位并解码目标帧后起播，缩略图、增强和弹幕随后准备。普通播放和短剧共用此路径。


- HLS 分片补货由 [prefetch.ts](../frontend/src/utils/ts-cache/prefetch.ts) 持有连续未播放库存／冗余和最多三路预取；低缓冲或卡顿期间按最早期限唤醒协助，优先处理临近缺口，不重复获取已被占用的分片；[transfer.ts](../frontend/src/utils/ts-cache/transfer.ts) 统一资源／字节区间所有权、消费者、真实请求次数与限频重试。联查普通播放、短剧、详情／下一项预热、缩略预览、暂停／拖动／清晰度切换、缓存失效与退出释放。坏片提示经 [playbackSource.ts](../frontend/src/player/hls/playbackSource.ts) 的依赖核对到 [VideoPlayer.vue](../frontend/src/components/VideoPlayer.vue)；同片网络失败后由 `resumeCachedFragment` 按共享传输结果和完整缓存提前结束待重试计时，正常单片交付仍由 loader 完成。至少五次实际重试、明确阻塞和后续下载证据同时满足才允许用户选择跳过。统计与诊断复用 `usePlaybackTelemetry` 和既有播放器快照；其中 `cachedPlaybackRanges` 按当前清单时间索引匹配完整内存分片，`player/mediaRanges.ts` 合并实际缓冲和缓存时间区间供 VideoPlayer／PortraitPlayerControls 的轨道显示，保留缺口，useVideoInfo 的可播秒数只取媒体元素当前位置连续缓冲；重载清空旧索引，投屏不沿用手机缓冲。原生 HLS 不宣称启用 JS 调度。当前参数、预算和设备验收边界见[视频播放与来源反馈](development.md#视频播放与来源反馈)。

- HLS 进度回调的数据可被 worker 同步转移；[loader.ts](../frontend/src/utils/ts-cache/loader.ts) 必须先拥有缓存副本再转发，联查内存缓存、磁盘写入、非流式与字节区间响应和缩略预览。命中验证还涉及 [memory-cache.ts](../frontend/src/utils/ts-cache/memory-cache.ts) 的读取／预取判定；缓存有意跨页面保留，坏条目必须逐项失效并回退拉取，不能仅修新写入而让重新进入继续挂起。详情集数的已看色／底部进度由 [detail.css](../frontend/src/styles/views/detail.css) 维护，不依赖 hover 才可见。桌面播放场景独自覆盖整窗、保留底层侧栏与缓存页面原尺寸的装配由 [DesktopVideoShell.vue](../frontend/src/modes/DesktopVideoShell.vue) 拥有，系统栏进度的行程由实际进入动画决定，次级返回只有四分之一屏；页面展开与收拢见 [routeMotion.ts](../frontend/src/mobile/routeMotion.ts)／[MobileRouteStage.vue](../frontend/src/mobile/MobileRouteStage.vue)；移动端保留自己的路由策略。

- 播放退出还联查 [releaseAnimations.ts](../frontend/src/player/releaseAnimations.ts) 与公共 animations.css 的根释放标记，覆盖子树和伪元素，防止重置进度时重新启动动效。Home 的 `scheduleHomeRefresh` 与 Detail 的返回进度刷新共用 [sceneTasks.ts](../frontend/src/motion/sceneTasks.ts)：消费舞台通过 `sceneMotionKey` 发布的进入／离开／取消及手势状态，结束后合并刷新，兜底等待最多2秒，不查询同级 DOM 动画；停用、再次调度与销毁取消计时器、帧及等待，检查当前路由与迟到结果。
- Detail 的进度、可见性和返回事件合并到 `scheduleDetailRefresh`；只读取当前作品的进度，百分比未变化时保留引用，不在读取路径强制写存储。历史读取共享在途请求，推荐及关联来源在过渡结束后再读取；停用／换作品／销毁取消视图请求，代次拦截迟到结果，取消不报请求失败；移除定时补刷。全屏期间内嵌 WebView 保持可见并位于不透明 custom view 后面，不在退出时重建其显示面；MainActivity 保存窗口旋转策略，进出时使用 jumpcut 避免系统额外缩放／黑帧动画，原生恢复确认后还原原策略。全屏原生请求在 `api/mobilePlayer.ts` 持有进入／全屏／退出／关闭状态，重复 release 返回同一个完成承诺，退出期间忽略迟到 entered；平台回滚等待同一身份的原生方向／布局确认后再退出浏览器，不能释放新请求。
- 换源接力同时检查 `Player.loadFromSource` → `VideoPlayer.continuation` → `usePlaybackResume`：已验证的来源替换由 MobileRouteStage 的 `secondaryInstanceKey` 保留页面现场；身份仍按真实来源／作品／集号更新。旧源保存完成后提交新详情，新媒体定位后的有效进度由 `pendingSourceHistory` 强制写入目标来源，失败反馈且限频重试；历史最新来源影响首页继续观看、详情与历史页，不删除旧源记录。片头或剪辑偏移通过现有时间输入人工校准。
- 桌面右栏 [PlayerInformationPanel.vue](../frontend/src/player/views/PlayerInformationPanel.vue) 的简介、选集、播放源依次占可用高度的 27%／45%／28%，分区不随异步来源、线路和集数增减改变。`player-information.css` 用零最小尺寸 Grid 分配高度；`side-source-scroll` 和 `side-episode-scroll` 独立纵向滚动，分区标题、排序与探测操作保留在滚动区外，探测位于播放源标题右侧、可用源数量左边。移动端从线路抽屉手动发起。简介超出固定区域时内部滚动；窗口缩放按同一比例重算，折叠仍由原面板控制。完整列表不设置展开状态，移动分组和抽屉不采用此桌面分区。媒体全屏状态由 VideoPlayer 暴露给 PlayerPanelToggle；全屏隐藏右栏的选择器覆盖其 scoped Grid 布局，同时隐藏面板开关，退出后沿用原折叠状态；顶部拖拽区拦截 click／dblclick 冒泡。应用 [Sidebar.vue](../frontend/src/components/Sidebar.vue) 的导航滚动容器与固定来源底栏分开。
- 普通播放和短剧共享 [useDesktopPlaybackKeys.ts](../frontend/src/player/page/useDesktopPlaybackKeys.ts) 的文档监听与输入作用域；[usePlayerChrome.ts](../frontend/src/player/usePlayerChrome.ts) 拥有自动隐藏计时器。短剧外层全屏宿主的 pointermove 在接近底部时恢复底栏，宿主变更／卸载解绑；暂停、底栏悬停和时间输入保持可见，桌面选集只在底栏提供一处，移动保留简介旁入口。联查 PortraitPlayerControls 的 Teleport 宿主、指针穿透和 PlayerDesktopControls 的 engaged。
- 页面编排在 [Player.vue](../frontend/src/views/Player.vue)，媒体组件在 [VideoPlayer.vue](../frontend/src/components/VideoPlayer.vue)。详情请求按调用身份取消，媒体等待由 watchMediaWait 绑定到单次播放会话，离线仍允许缓存起播。[playbackControl.ts](../frontend/src/player/playbackControl.ts) 持有自动起播尝试、忙碌状态、显式续播意图及有界延迟重试，取消使旧尝试失效。[playbackSession.ts](../frontend/src/player/playbackSession.ts) 持有媒体代次、监听信号、延迟任务和首帧回调；换媒体统一先失效旧会话并释放 HLS、续播、增强与统计，再安排下一次加载。联查 [preparation.ts](../frontend/src/player/preparation.ts)、[hls](../frontend/src/player/hls/)、暂停／投屏／前后台打断。[ShortDrama.vue](../frontend/src/views/ShortDrama.vue) 共用同一实现。
- 详情 `Detail.loading` 从挂载前即成立，防止共享 video store 的旧条目先露出再被加载替换。手机次级 KeepAlive 上限为一个页面并包含 Detail，返回复用大集表和滚动位置；Detail 消费 committed 活动状态，隐藏时不刷新进度，激活时经 video store 的 `hasCurrentDetail` 校验来源／作品身份，必要时恢复原路由数据，并刷新历史／收藏。详情 `.episodes-grid` 与手机播放 `.side-episode-scroll` 持有有界滚动视口；标题、排序保留在外。日期集的紧凑布局由 EpisodeLabel 统一，联查详情、播放侧栏和手机抽屉。手机 PlayerInformationPanel 仅在有效豆瓣 ID 存在时装配评论页签，并处理 ID 消失回到简介。
- 普通手机 VideoPlayer 的暂停续播入口在右下角，小屏／全屏图标为 40px／64px；共享 ResizeObserver 读取控制栈实际高度，经 `--cczj-player-control-height` 避让，宿主卸载时一并释放。图标位移消费覆盖动效的进入／退出曲线和关闭规则。独立 mini-progress 只在播放、控制栏隐藏且未锁定时出现，不截获拖动。联查 CczjMobilePlayerControls、fullscreen 控件换行、暂停／恢复、投屏及短剧独立控件。
- 集数状态同时关联详情 [detail.css](../frontend/src/styles/views/detail.css)、桌面黑底面板 [player-information.css](../frontend/src/styles/components/player-information.css)、移动侧面板 [media.css](../frontend/src/styles/mobile/media.css) 与 Player 的选集抽屉；手机颜色在 [presentation.css](../frontend/src/mobile/player/presentation.css) 的主题根解析，避免抽屉局部调色板覆盖。详情及移动已播填充使用主题实色／反色进度，桌面黑底单独适配；进度数据仍共用历史及 `getEpWatchPct`，不能按样式另存一套已播状态。
- HLS 版本在 [package.json](../frontend/package.json) 与锁文件精确固定；主播放 [playbackSource.ts](../frontend/src/player/hls/playbackSource.ts)、预览 [useThumbnailScrubber.ts](../frontend/src/player/useThumbnailScrubber.ts) 共用 [worker.ts](../frontend/src/player/hls/worker.ts) 和 [ts-cache/loader.ts](../frontend/src/utils/ts-cache/loader.ts)。升级需同步 loader 配置／回调、缓存与字节区间、主播放优先、取消和 worker 构建产物，不使用独立 CDN worker 或另一版本的 loader。
- 偏好由 [usePlaybackPreferences.ts](../frontend/src/player/usePlaybackPreferences.ts)、[settings.ts](../frontend/src/player/settings.ts) 管理；桌面控件在 [player/views](../frontend/src/player/views/)，手机控件在 [CczjMobilePlayerChrome.vue](../frontend/src/mobile/CczjMobilePlayerChrome.vue)、[CczjMobilePlayerControls.vue](../frontend/src/mobile/CczjMobilePlayerControls.vue)、[CczjMobilePlayerDrawer.vue](../frontend/src/mobile/CczjMobilePlayerDrawer.vue)。改变设置项还需检查两端显示值和快捷键／手势入口。
- 全屏、画中画、音量、亮度和投屏在 [player/platform](../frontend/src/player/platform/)、[platform/fullscreen.ts](../frontend/src/platform/fullscreen.ts)、[api/mobilePlayer.ts](../frontend/src/api/mobilePlayer.ts)；移动视频尺寸由 [videoLayout.ts](../frontend/src/utils/videoLayout.ts) 用容器单位随宿主布局同步变化，旧 WebView 保留像素回退；增强画布继续跟随同一视频几何。原生退出确认联查 `prepareDeviceFullscreen.release`、`MainActivity.finishFullscreenExit` 和 `fullscreenPhase`，包含按钮、系统返回、超时、销毁和新所有者。增强处理在 [enhancementPipeline.ts](../frontend/src/player/enhancementPipeline.ts)，字幕在 [useSubtitles.ts](../frontend/src/player/useSubtitles.ts)。弹幕面板PlayerDanmaku常用层为类型屏蔽及四个DanmakuRange滑杆，高级层拥有精确数值／字体／预览／匹配诊断，类型屏蔽反向消费原显示布尔值不迁移Key；Android返回经VideoPlayer → PlayerDanmaku.back先回常用层，桌面Escape和Tab焦点随层切换。移动frame.css的select-panel优先消费局部bg-card，公共Select非inline列表按触发控件的固定配色白名单携带到Teleport，联查应用设置／阅读器和播放器inline路径；弹幕强调透明层显式局部声明。弹幕样式由 `player/danmaku/textStyle.ts` 统一测量／绘制和预览，`typeface.ts` 持有同源内置 CCZJ 弹幕黑体及 HMR 撤销，默认系统字体，选中后加载，缺字回退；`preferenceStore.ts` 共享偏好与settingsQueue，联查PlayerDanmaku面板、DanmakuCanvas、timeline的显示偏好及失败重试。DanmakuSources只提交来源启停与优先级。Go 的 `matchProvider`、`probeMatch`、`Store.Cached` 共同决定有界目录补查、分类冷却及短期缓存，联查空窗口、旧记录、重进与过期；缓存策略见[视频弹幕](adr/0017-errors-and-video-danmaku.md#视频弹幕)。滚动速度按视口归一且同屏有界，字号连续缩放，顶部／滚动／底部共同消费显示区域与避让；手机竖屏、桌面与原生全屏复用，短剧未传danmaku-key时不装配弹幕。字体来源、授权、APK静态证据及设备验收边界见[弹幕排版与设置](cczj-styles.md#弹幕排版与设置)。弹幕涉及 [player/danmaku](../frontend/src/player/danmaku/)、[DanmakuSources.vue](../frontend/src/views/DanmakuSources.vue)、[api/danmaku.ts](../frontend/src/api/danmaku.ts) 与 [app/danmaku](../app/danmaku/)。
- DLNA 会话由 [cast.Service](../app/cast/service.go) 持有目标媒体和设备身份；[discovery.go](../app/cast/discovery.go) 刷新设备时保留会话，[status.go](../app/cast/status.go) 通过 TrackURI／CurrentURI 返回 `media_state`。传输出口在 [service/cast.go](../app/service/cast.go)，手机 [CczjMobileCast.vue](../frontend/src/mobile/CczjMobileCast.vue) 统一持有 [CczjMobileCastRemote.vue](../frontend/src/mobile/CczjMobileCastRemote.vue) 的 compact／page／fullscreen 呈现，内嵌视图 Teleport 到播放器，展开复用 CczjMobilePlayerDrawer 的 expanded 布局和 header 插槽；发送回执到达即通过 open 自动打开遥控页，全屏确认后仍保留页面；selected 拥有遥控呈现，announced 仅拥有已确认的本地播放交接，等待起播也能看状态、停止或换线路，无进度的手动确认仅声明电视已有画面。退出／系统返回交给既有 fullscreen 控制器且保留投屏。息屏／后台停止前端状态查询，Go 局域网媒体转发与 Android connectedDevice 前台服务继续执行，正常后台返回保留遥控；强制关闭后冷启动不自动重建遥控，需重新选择设备。联查横屏短视口的纵向层次、标题栏命中区域、本地锁屏／续播／增强分割线的避让；经 CczjMobilePlayerChrome 的 connected／stopped／status 连接 VideoPlayer 的本地暂停保护、HLS suspend、电视进度和历史保存。Android 发现通过 `platform.cast.interfaces → readCastInterfaces → WailsJSBridge.playerCastInterfaces → CczjPlayerDevice.castInterfaces` 获取 ConnectivityManager／LinkProperties 的 Wi-Fi／以太网 IPv4 与索引，校验后进入 `DiscoverCastDevicesOnInterfaces`；Go 绑定本地地址并设置多播接口，不依赖 Android 受限的 netlink 接口枚举。联查原生网络信息失败、旧宿主缺桥接回退、组播锁释放、取消、关闭及再次搜索；桌面和旧宿主保留 `DiscoverCastDevices`。会话还需联查旧媒体状态、有效时钟推进的自动确认、无有效进度（含地址已匹配）的用户主动确认、重新发送／更换设备／系统镜像入口、关闭面板、切后台、停止与再次进入；`matched` 仅表示地址归属，不单凭 PLAYING／地址回显自动交接；相邻时钟样本随重发、跳转、查询失败和前后台切换重置。未确认、续播跳转待确认和 `other` 不写入本片进度，usePlaybackResume.canSave 阻止投屏期间以本地暂停时间回填；遥控的 lines 插槽复用 Player → PlaybackRouteList 的线路／来源选择，CczjMobilePlayerChrome.back → CczjMobileCast.back 先返回遥控并恢复线路按钮焦点，同 mediaKey 或经父页校验的 continuation 才向当前设备自动重发，等待新的 seek_ready 后恢复已核对的电视时间或待确认的用户目标，并在新会话就绪后恢复原暂停状态，换集仍撤销旧会话；失败保留重试与停止入口，不查询旧会话为新线路背书。自动续播 Seek 等待本次媒体时钟推进的 seek_ready，手动确认保持从头播放；查询失败不恢复本地视频；停止失败后的显式断开释放手机保护，不冒称电视已经停止。[readiness.go](../app/cast/readiness.go) 按设备串行发送／控制并按 session 跟踪起播证据，发现刷新保留状态；Seek 前重新核对本次媒体、有效时钟和实际推进，拒绝时不发送 SOAP Seek。Play 接受、Seek 目标及 seek_ready 进入原操作日志。SOAP 402／714 元数据回退、Play 701 有界重试及暂停 Seek 501／701 的恢复播放／跳转／恢复暂停由后端拥有，不在视图另建重试队列。[CastRelay](../app/proxy/cast_relay.go) 复用手机 [HLSService](../app/proxy/hls.go) 的客户端／Cookie／请求头，将子列表、分片、密钥和初始化段改写到受会话及接收端 IP 约束的局域网地址，保留 Range／HEAD，TrackURI 通过实际登记资源核对归属；[app.go](../app/service/app.go) 装配，最后一个会话经 [cast_host_android.go](../app/service/cast_host_android.go) 停止原生前台服务与 CPU／Wi-Fi 锁，[lifecycle.go](../app/service/lifecycle.go) 关停等待。发现保存实际接收接口用于绑定，重发／停止／过期撤销资源；源站检查、电视首个请求／字节与有界失败日志覆盖实际取流，原始电视状态与 relay_health／confirmation_state／position_state 分开，seek_ready 由后端统一判断；45秒无媒体阶段超时由Go拥有，120秒仍无媒体撤销，显式暂停挂起起播期限；媒体推进清理可恢复历史故障，首字节与完成分别记录。PlayCastVideo／PlayCastVideoWithOptions 返回 request_id／cast_session_id；选项按会话选择手机转发或电视直连，直连标为 unobservable；默认从头发送，可选择下次续播。[cast_probe.go](../app/proxy/cast_probe.go) 在转发45秒仍无媒体且未暂停时抽样检查一条HLS链（最多6次、8秒、约770KiB），源检查与电视请求分别记录，不能据此认定接收端兼容；ReleaseCastSession 按会话撤销；切模式由 application_mode.go 释放会话。诊断导出联查 diagnostics_export.go／diagnosticrecording/timeline.go 的固定字段及 cast-native 原生证据。联查手机本地／iOS 共享 HLS、后台、原生权限、失败重试与应用退出。未新增转码或私有 SDK；根因日志、协议边界及第三方 REA 依据见 [Android 投屏说明](android.md#投屏发现与接收协议)。

联查重点：新旧媒体会话交接、缓冲与暂停、换源同集确认、普通和短剧的 `resumeImmediately`／进度落盘、`usePlaybackInterruptions` 的后台暂停和前台起播、设备亮度恢复、全屏返回、字幕对象 URL、Canvas／GPU／弹幕资源释放。修改倍速、画面适配、自动连播或快捷键时，联查普通播放与短剧，不能只改一份控制条。

播放器首次匹配未获得绑定且存在超时的来源时，[useDanmaku](../frontend/src/player/danmaku/useDanmaku.ts) 按超时来源的最早重试期限安排一次重试。返回逐源记录时，retryProviders 只包含到期的超时来源，并与当前启用列表取交集。没有逐源结果的请求级超时按现有顺序重试。隐藏期间不发起，回到前台复核播放身份，关闭弹幕、切集或卸载时清理。

弹幕互动从 [VideoPlayer.vue](../frontend/src/components/VideoPlayer.vue) 的视频表面输入进入 [PlayerDanmaku.vue](../frontend/src/player/danmaku/PlayerDanmaku.vue) 和 [DanmakuCanvas.vue](../frontend/src/player/danmaku/DanmakuCanvas.vue)，单条暂停由 [timeline.ts](../frontend/src/player/danmaku/timeline.ts) 保留进度，+1 反馈与源管理共用 [DanmakuLikeFeedback.vue](../frontend/src/player/danmaku/DanmakuLikeFeedback.vue)。联查桌面单／双击、移动点击／拖动、遮罩、锁屏、投屏、全屏尺寸与后台；换集、换弹幕池、拖进度或卸载清理。仅消费实际已绘数据，在前端会话反馈。[textBitmaps.ts](../frontend/src/player/danmaku/textBitmaps.ts) 复用在屏文字，位图与排布共用实测字形宽度和双侧内边距。高密度下按实际入场位置保留与字号成比例的间距，顶排和底排按相同几何避让。联查字体加载、字号、描边、缩放、寻址后失效及来源预览边缘遮罩。

弹幕来源注册和身份规则归 [Go 来源目录](../app/danmaku/providers.go)，前端设置页、来源名称和 [匹配响应解码](../frontend/src/api/danmaku.ts) 共用 [前端来源目录](../frontend/src/constants/danmakuSources.ts)。联查默认全启用、旧设置解码、批量启停、优先来源、逐源探测、备选正文就绪后的 500 毫秒优先等待和三路并发上限、重复诊断来源校验、[窗口](../app/danmaku/service.go) 首段交付、后续窗口、局部缺段和 [播放回退](../frontend/src/player/danmaku/useDanmaku.ts)。

[match_catalog.go](../app/danmaku/match_catalog.go) 先校验并复用同一单集的已验证绑定，再从同一播放来源和源内作品的其他绑定或按弹幕来源保存的非空窗口记录恢复目录引用，回读目录后重新校验目标单集。旧 B 站官方剧集绑定通过已有 season ID 和 CID 校验。[match_search.go](../app/danmaku/match_search.go) 按弹幕源及带季号的作品身份共享搜索失败记录；有目录证据时可直接补查目标集。[B 站搜索](../app/danmaku/bilibili.go) 对有年份的电视剧先查 B 站首播年份索引首页，完整季名唯一精确命中后进入分集核对。索引等待超过一秒时用出站空闲名额错峰搜索关键词，常规请求继续使用共享队列。索引暂时失败且关键词无匹配时保留接口错误，避免写入作品未命中的搜索冷却。其余情况按系列名及完整季名检索官方分类。官方候选缓存与手动搜索分开。[match_store.go](../app/danmaku/match_store.go) 保存单集冷却并按新时长解释旧记录。联查切集、重进、重新开启弹幕、同名不同季、目录身份冲突及 [正文缓存](../app/danmaku/store.go) 的单集身份、有效期和淘汰。

芒果 TV 经 [mangoProvider](../app/danmaku/mango.go) 搜索、核对正片目录和读取分钟分片。联查默认优先级、三路并发、[临时搜索字段与共享请求身份](../app/netpolicy/identity.go)、作品／单集缓存隔离、启停保存与重进，以及匹配记录中的来源名称。

其他原生来源对应 [咪咕视频](../app/danmaku/migu.go)、[优酷](../app/danmaku/youku.go) 、[搜狐视频](../app/danmaku/sohu.go)、[乐视](../app/danmaku/leshi.go)、[西瓜视频](../app/danmaku/xigua.go) 和 [巴哈姆特动画疯](../app/danmaku/bahamut.go)。联查已有设置解码、默认源切换、共享 `Client` 出站目标、作品和单集隔离、播放器窗口缓存及匹配记录。优酷匿名会话由适配器在内存持有，超时或退出后释放。巴哈姆特联查 [共享繁简转换](../app/textvariant/chinese.go)、豆瓣标题归一化、正片语言分组及整集缓存到播放窗口的裁剪。

检索词：`pendingSourceHistory`、`secondaryInstanceKey`、`useDesktopPlaybackKeys`、`controlsVisible`、`createPlayerSettings`、`usePlaybackPreferences`、`PlaybackCheckpoint`、`createPlayerPlatform`、`usePlayerShortcuts`、`useMobilePlayerGestures`、`playerHoldSpeed`、`playerPictureFit`、`useDanmaku`、`mgtvEnabled`、`mangoProvider`。

## 短剧

- 入口 [ShortDrama.vue](../frontend/src/views/ShortDrama.vue) 按平台和 query 选择推荐流、剧场或单剧；[scene.ts](../frontend/src/player/shortDrama/scene.ts)、[session.ts](../frontend/src/player/shortDrama/session.ts) 与 [useShortDramaFeed.ts](../frontend/src/player/shortDrama/useShortDramaFeed.ts) 管理场景、候选和当前剧集。[ShortDramaTheatre.vue](../frontend/src/player/shortDrama/ShortDramaTheatre.vue)、[ShortDramaCatalog.vue](../frontend/src/player/shortDrama/ShortDramaCatalog.vue) 提供列表入口。
- 指定剧集直接开始读取详情，推荐流继续等待排除偏好。ShortDrama 在详情读取时准备播放器模块，已提交的可播放 URL 才会挂载播放器。准备期间显示加载指示，首轮确定为空或失败后显示对应恢复操作。[playbackSource.ts](../frontend/src/player/hls/playbackSource.ts) 并行准备传输地址、HLS 运行时和续播决策，自动续播与换线路从目标位置请求首片，首帧之后由 TsCache 补足库存。
- 翻页在 [useShortDramaPaging.ts](../frontend/src/player/shortDrama/useShortDramaPaging.ts)。手机以 `previousNeighbor`／`nextNeighbor` 从实际队列取得相邻封面，`useMobilePlayerGestures` 负责滑动、回拖与取消。推荐流首项下拉后由 `requestRefresh`／`cancelRefresh` 管理手动请求；刷新期间保留当前画面，取消或离开观看页作废旧结果。推荐排除及恢复在 [recommendationPreferences.ts](../frontend/src/player/shortDrama/recommendationPreferences.ts)；共享播放器、历史、收藏与分片缓存见相应小节。后端分类和推荐继续查 [app/media/short_drama.go](../app/media/short_drama.go)。
- 桌面观看布局由 ShortDrama 的 `drama-rail`／`drama-info` 和 [PortraitPlayerControls.vue](../frontend/src/player/views/PortraitPlayerControls.vue) 共同呈现；简介先与剧名规范化去重，再在原页展开或复用 CczjMobilePlayerDrawer，选集入口仍在底栏。`introExpanded`／drawer 与 VideoPlayer 的 `portraitControlsPinned` 连接显隐；展开、换剧、离场、滚轮与快捷键作用域一起检查。底栏隐藏保留布局占位及作品信息，鼠标接近底部才恢复；右栏和页头独立消费观看状态、hover／focus。普通播放继续使用自己的 mousemove 恢复规则，PlayerDesktopControls 的悬停与时间输入共用 engaged 状态。
- 桌面观看区的两侧、标题栏和原生缩放预留边使用同一深色。App 按已提交的 `shortDramaScene` 切换背景，短剧翻页的临时帧仍由 useShortDramaPaging 持有。桌面底栏静音入口复用既有 commands.mute；移动端保留时间和全屏触摸区。
- 默认源与分类链：source store 的 currentSourceKey → api/video → GetShortDramaPage，首轮获取真实 list 类型表；[cms_xml.go](../app/collect/cms_xml.go) 保留类型元数据，[category_parents.go](../app/collect/category_parents.go) 针对已确认来源补齐官方层级，[source_categories.go](../app/db/source_categories.go) 管理 SQLite 层级与范围。剧场、推荐、父级禁用、远端准入与本地可见性共用自动范围，不按标题推断，不提供子分类界面。
- [short_drama_cursor.go](../app/media/short_drama_cursor.go) 拥有有界分类分页游标；联查 GetShortDramaPage、useVideoList、useShortDramaFeed 的续传、去重、筛选、取消与旧游标失效。来源 ID、接口、筛选及分类范围均参与身份，不能跨来源或改变筛选后继续旧分页。
- 剧场经 useVideoList 先读目录再静默补充，同一来源切筛选时保留上一次可用列表，成功返回后以目标筛选数据替换。推荐先调用 GetShortDramaRecommendations，远端发现返回的分类页直接进入同一排除规则及随机排序，后台预备限于下一个标题。SHORT_DRAMA_FRESH_MS 共用刷新间隔，GetShortDramaPage 的 refresh 请求策略合并在途工作。静默失败保留内容，换源、离场及销毁停止提交和预取。旧手动分类绑定、字段及迁移 26 保留兼容，源导入导出仍携带已知父级。
- 桌面 KeepAlive 保留 ShortDrama 剧场，离场仍停止媒体和请求；骨架与真实网格共用 `--theatre-columns`、间距和海报比例，公共 Skeleton 使用 `--cczj-skeleton-columns` 适配。`remoteEmpty` 仅表示无筛选的已识别分类返回空；与关键词无匹配、分类禁用和请求失败分别反馈，不把没有缓存等同于需要先采集。

联查重点：`view=feed`／`view=theatre`、平台默认场景、切单剧再返回、下一项预备、屏蔽后已预备结果、翻页取消、快照释放与首帧准备。推荐偏好、来源分类和全局当前源是不同状态，不能通过修改另一状态间接“修好”当前列表。

检索词：`shortDramaScene`、`useShortDramaSession`、`useShortDramaFeed`、`useShortDramaPaging`、`short_drama`、`GetShortDramaPage`。

## 小说漫画与阅读共享能力

- 大 JSON 原文与 `.gz` 副本由 [compress-embedded-json.mjs](../scripts/compress-embedded-json.mjs) 同步，调用方在 [source_catalog.go](../app/library/source_catalog.go)、[quality/corpus.go](../app/library/quality/corpus.go) 和 [source_maintenance.go](../app/library/source_maintenance.go)；按需解压复用 [payload/decode.go](../app/payload/decode.go)。联查社区源预览、质量检测、拼音检索的已有语料消费者及 Windows／Android 构建、静态检查，禁止原文与 gzip 同时嵌入或全量解压常驻。

| 关系 | 当前入口与所有者 |
| --- | --- |
| 小说发现、详情与数据 | [NovelHome.vue](../frontend/src/novel/views/NovelHome.vue)、[NovelCatalog.vue](../frontend/src/novel/views/NovelCatalog.vue)、[NovelSearch.vue](../frontend/src/novel/views/NovelSearch.vue)、[NovelBook.vue](../frontend/src/novel/views/NovelBook.vue) → [novelLibrary.ts](../frontend/src/novel/data/novelLibrary.ts)、[api/novelBrowse.ts](../frontend/src/api/novelBrowse.ts)、[api/library.ts](../frontend/src/api/library.ts)。 |
| 漫画发现、详情与数据 | [ComicHome.vue](../frontend/src/comic/views/ComicHome.vue)、[ComicCatalog.vue](../frontend/src/comic/views/ComicCatalog.vue)、[ComicSeries.vue](../frontend/src/comic/views/ComicSeries.vue) → [repository.ts](../frontend/src/comic/data/repository.ts)、[api/comicBrowse.ts](../frontend/src/api/comicBrowse.ts)、api/library；[ComicTrending.vue](../frontend/src/comic/components/ComicTrending.vue) 是另一内容入口。 |
| 小说阅读与偏好 | [NovelReader.vue](../frontend/src/novel/views/NovelReader.vue)、[NovelSettings.vue](../frontend/src/novel/views/NovelSettings.vue)、[NovelReaderPreferences.vue](../frontend/src/novel/components/NovelReaderPreferences.vue)；[novel/reader](../frontend/src/novel/reader/) 持有会话、排版、分页、翻页和进度，[readingState.ts](../frontend/src/novel/readingState.ts) 持有书架、进度和偏好。 |
| 漫画阅读与偏好 | [ComicReader.vue](../frontend/src/comic/views/ComicReader.vue)、[ComicSettings.vue](../frontend/src/comic/views/ComicSettings.vue)、[ComicReaderPreferences.vue](../frontend/src/comic/components/ComicReaderPreferences.vue)；[comic/reader](../frontend/src/comic/reader/) 持有会话、页面和进度，[state.ts](../frontend/src/comic/state.ts) 持有追漫、进度和偏好。 |
| 目录、换源与预取 | [ChapterTools.vue](../frontend/src/reading/ChapterTools.vue)、[ReaderSheet.vue](../frontend/src/reading/ReaderSheet.vue)、[useCatalog.ts](../frontend/src/reading/useCatalog.ts)、[useSourceSwitch.ts](../frontend/src/reading/useSourceSwitch.ts)、[api/readingSources.ts](../frontend/src/api/readingSources.ts)、[chapterPrefetch.ts](../frontend/src/reading/chapterPrefetch.ts)、[contentCache.ts](../frontend/src/reading/contentCache.ts)。换源面板分别在 [NovelSourceSwitch.vue](../frontend/src/novel/components/NovelSourceSwitch.vue)、[ComicSourceSwitch.vue](../frontend/src/comic/components/ComicSourceSwitch.vue)。 |
| 输入、亮度与持久化 | [ReaderInputPreferences.vue](../frontend/src/reading/ReaderInputPreferences.vue)、[inputPreferences.ts](../frontend/src/reading/inputPreferences.ts)、[useReadingBrightness.ts](../frontend/src/reading/useReadingBrightness.ts)、[reading/persistence.ts](../frontend/src/reading/persistence.ts) → [facade_reading_state.go](../app/service/facade_reading_state.go) → [readingstate](../app/readingstate/)／[db/reading_state.go](../app/db/reading_state.go)。 |
| 内容与图片出口 | [facade_library.go](../app/service/facade_library.go)、[facade_reading_sources.go](../app/service/facade_reading_sources.go) → [library](../app/library/) → [provider](../app/provider/)；漫画图片还涉及 [proxy/image_context.go](../app/proxy/image_context.go)、[proxy/imgproxy.go](../app/proxy/imgproxy.go)。 |

漫画频道在新频道暂无缓存时保留已呈现的旧卡片，取得目标频道结果后替换。榜单仅展示所选榜单的缓存，隐藏时取消刷新。本地漫画目录经 useCatalog 在重查筛选或返回时保留已读列表，分页只使用与当前筛选一致的游标，空结果按筛选、空目录和已启用来源区分。小说阅读目录的后台刷新与手动操作共用请求身份，切章作废旧请求。封面继续经 ComicCover 复用已有图片缓存。

联查重点：设置页预览与阅读中设置是否同步、排版重算后可见文字恢复、章／话跳转和翻页交接、相邻内容准备、目录刷新和缓存、失败换源、亮度所有权、退出保存。书架与追漫入口分别在 [NovelShelf.vue](../frontend/src/novel/views/NovelShelf.vue)、[ComicLibrary.vue](../frontend/src/comic/views/ComicLibrary.vue)。章节文本、漫画图片和页码定位具有不同语义，联查共享规则不意味着合并两种阅读器。

检索词：`useNovelReading`、`useComicState`、`readingPersistence`、`readingRecord`、`refKey`、`LibraryNovelContext`、`LibraryComicContext`、`LibraryRefreshChapterText`、`LibraryChapterPages`、`useNovelPageTurn`、`systemBrightness`。身份匹配与来源供给另见[阅读设计](reading-source-routing-design.md)及[实现说明](reading-source-routing-implementation.md)。

## 历史进度与收藏

- 视频收藏：详情／普通播放／短剧 → [usePlaybackFavorites.ts](../frontend/src/player/page/usePlaybackFavorites.ts)／[FavFolderModal.vue](../frontend/src/components/FavFolderModal.vue) → [facade_favorite.go](../app/service/facade_favorite.go) → media／数据库。[Favorites.vue](../frontend/src/views/Favorites.vue) 还消费 [favoriteFolders.ts](../frontend/src/stores/favoriteFolders.ts) 与 [favoritesSync.ts](../frontend/src/stores/favoritesSync.ts)，收藏归属和收藏本身需一起检查。FavFolderModal 的 player 外观由普通播放和桌面短剧显式传入，经公共 Modal.panelClass 作用于实际浮层；固定深色、320px宽及紧凑留白，详情入口保留默认应用主题与尺寸，数据、确认和取消共用原控制器。
- 视频进度：媒体状态 → [useEpisodeHistory.ts](../frontend/src/player/page/useEpisodeHistory.ts)、[usePlaybackProgress.ts](../frontend/src/player/usePlaybackProgress.ts)、[usePlaybackResume.ts](../frontend/src/player/usePlaybackResume.ts)、[episodeProgress.ts](../frontend/src/utils/episodeProgress.ts) → [facade_history.go](../app/service/facade_history.go)。[History.vue](../frontend/src/views/History.vue)、详情集表、普通播放与短剧共同显示或消费进度；浏览器现场进度与 SQLite 观看历史并存，历史页按最近 N 条多读一条判断是否还有下一页。读取成功才扩大窗口，失败保留重试入口，离场、删除和清空会作废旧读取并停止后续补图。
- 视频封面：[mapping.go](../app/db/mapping.go) 为收藏和历史按来源与视频 ID 读取封面，缺少来源封面才使用全局封面。历史页、首页与搜索页继续观看直接消费返回的封面；历史缺失项按卡片补齐，先查详情缓存。[详情服务](../app/detail/service.go) 在源站详情未返回封面时沿用同来源目录封面。
- 小说／漫画书架、追漫、最近阅读和偏好使用上一节的模式 store → readingPersistence → SQLite 链；旧浏览器值仅作为迁移来源。不要将视频收藏刷新信号或同名作品当作阅读身份。

联查重点：新增／取消收藏、移动或删除收藏夹、清历史后的续播和集表提示、换源同集映射、进度保存失败与退出收尾、已打开页面的刷新。恢复备份也会改变这些数据，应联查存储与恢复小节。

检索词：`bumpFavoritesRefresh`、`favRefreshTick`、`AddFavorite`、`RemoveFavorite`、`SaveWatchHistory`、`GetHistoryPosition`、`ClearAllHistory`、`epProgressKey`、`playbackTime`、`ReadingStateApply`。

## 缓存与失效

| 层次 | 当前入口与关联 |
| --- | --- |
| 普通播放源探测 | [useSourceCatalog.ts](../frontend/src/player/page/useSourceCatalog.ts) 复用本库作品匹配和远端搜索，线路清晰度按来源、作品和集数缓存，切集取消旧请求。后端 [ProbePlayLines](../app/media/playline_quality.go) 分线路读取当前集，只有全部线路都在等待时才推迟整组复查，按最早到期时间恢复。[sourceProbeCache.ts](../frontend/src/player/page/sourceProbeCache.ts) 持有文档内有界结果与来源／影片失效。桌面播放源标题与移动线路抽屉共用手动入口；重新打开优先展示缓存并静默复核过期结果，离场取消在途请求。 |
| 数据变更的跨端失效 | [app/cache/invalidate.go](../app/cache/invalidate.go) 的 `PublishCatalogChange`／`cache:invalidate` → [stores/cacheInvalidate.ts](../frontend/src/stores/cacheInvalidate.ts)；订阅在 [main.ts](../frontend/src/main.ts) 启动，后端 publisher 和详情实例由 [service/app.go](../app/service/app.go) 装配。事件使 [requestPipelines.ts](../frontend/src/api/requestPipelines.ts) 中对应类型的旧请求停止接受新订阅。详情和海报按源或影片拒收旧结果，当前播放保留线路，再次进入通过 `canReuseDetail` 判断是否需要重取。 |
| 视频详情、海报与图片 | [detail.Service](../app/detail/service.go)、[detailCache.ts](../frontend/src/stores/detailCache.ts)、[posterCache.ts](../frontend/src/stores/posterCache.ts)、[imageProxy.ts](../frontend/src/utils/imageProxy.ts)、[RemoteImage.vue](../frontend/src/components/RemoteImage.vue)；首页、收藏、历史、详情和搜索复用海报代理的原图缓存。桌面首页目录、推荐和继续观看，以及 Android 的 VideoCard、历史、搜索推荐、详情推荐、推荐页和回收站通过 [poster_card.go](../app/proxy/poster_card.go) 直接读取二进制缩略图，尺寸最多 480×720，派生图与原图分键共用磁盘缓存预算。图片解码串行执行，只有适合缩放的静态图才生成派生图，保留透明通道及原始宽高比。Android 由 MainActivity 的 serveMediaProxy 将 /__cczj/poster-card 转给 [MediaBridge](../app/proxy/media_bridge.go)，保留查询和响应类型。离开准备范围释放 Android 卡片图片，缩略图失败回退原图。轮播与详情主图仍走原图。原图绑定和历史／搜索补全通过 [sharedRead.ts](../frontend/src/utils/sharedRead.ts) 在最后一位订阅者取消时停止工作。Go 原图与派生图各自合并同址请求，原图出网最多四路，退出时由 Service.Close 收尾。查 [imageRelease.ts](../frontend/src/utils/imageRelease.ts) 的回页保留与后台释放、移动 VideoCard 的近视口加载及后端 proxy 的来源上下文。Go 详情预算估算包含目录、影片、兼容集表与各线路。单条超过 32 MiB 时跳过缓存，保留其他影片。前端 [trimStorageRecord](../frontend/src/platform/storage.ts) 统一按条数和估算字节淘汰，海报元数据 500 条／1 MiB，代理持久副本 80 条／1 MiB。详情持久副本同时收敛条数、单条和总字节预算，旧快照读入同样过滤，失效取消迟到压缩结果。 |
| HLS 内存与磁盘 | [tsCache.ts](../frontend/src/utils/tsCache.ts)／[ts-cache](../frontend/src/utils/ts-cache/)、[tsCacheDisk.ts](../frontend/src/utils/tsCacheDisk.ts)、[player/hls](../frontend/src/player/hls/)；disk-cache.ts 持有最近分片待提交键及访问时间表；prefetch.ts 的 setTransportActive 与 playback-lifetime.ts 的最后播放器释放共同控制自动维护暂停／空闲提交，换集前由 api.ts 捕获旧位置附近分片。暂停时 checkpointPausedTransport 保存当前位置附近的完整分片，恢复播放及新传输中止维护，显式失效取消待写。磁盘 256 MiB／七天／2048 片，旧 v2 无 accessedAt 回退 ts；本地代理传递上游清单缓存指令。IndexedDB v3 保留 v2 分片，按剧集、完整线路地址和清单地址保存主清单与已结束的点播清单，最多 32 条／8 MiB，与分片共用写入后七天的磁盘保留期。内存仍最多复用 60 秒；禁止保存或复用前必须验证的源站指令继续生效。超过源站新鲜期的点播媒体清单仅在本地具备续播所需分片和初始化段时用于起播。普通播放、短剧和预热共享按需读取，来源／作品／全部失效同步清理。鉴权、命中磁盘后的 404／410 或解析失败触发限频回源。首个正片分片记录来自内存、磁盘或网络。前后端媒体代理与下载是不同使用者，不能只改 IndexedDB 名称就认为所有缓存已迁移。 |
| 阅读与来源证据 | [contentCache.ts](../frontend/src/reading/contentCache.ts)、[useNovelSourceCache.ts](../frontend/src/reading/useNovelSourceCache.ts)、[library/novel_source_cache.go](../app/library/novel_source_cache.go)、[db/novel_source_cache.go](../app/db/novel_source_cache.go) 及 [library/content.go](../app/library/content.go)。正文和页表的显式刷新按章节隔开旧请求，最后一个调用结束时释放版本记录。联查[小说会话](../frontend/src/novel/reader/session.ts)的正文更新与[漫画会话](../frontend/src/comic/reader/session.ts)的签名地址重试、几何重置和进度恢复。 |
| 清理与容量展示 | [app/cache/service.go](../app/cache/service.go) 的 `GetInfo` 经 [service/diagnostics.go](../app/service/diagnostics.go) 提供数据库与日志占用；[VideoDiagnosticsPanel.vue](../frontend/src/components/VideoDiagnosticsPanel.vue) 另行读取前端缓存计数和 `TsCache.diskCacheInfo()`。清理从各模块的 `clear`／`clearAll`／`dropAllSegmentCache` 等实际导出追踪调用方，不假设存在统一的清缓存界面或绑定。浏览器内存、IndexedDB、后端磁盘与 SQLite 业务记录不能混为同一容量或同一清理范围。 |

联查重点：身份、层次、容量／TTL、旧快照加载、失败冷却、在途请求和待写定时器。删除来源、采集提交、修改影片、清库与恢复数据后，分别确认哪些派生缓存失效、哪些原始业务记录保留；清理后阻止迟到结果回填。不能将视频失效事件假定为阅读缓存的通用清理协议。

检索词：`cache:invalidate`、`PublishCatalogChange`、`dropDetailCache`、`dropSourceCache`、`dropVideoCache`、`clearAll`、`invalidate`、`createDebouncedWriter` 及具体 CCZJ Key。

## 来源采集与网络

- [Sources.vue](../frontend/src/views/Sources.vue) 在前台激活时由 ProbeSources 批量巡检，ProbeSource 单源复查。两者经 [runSourceProbe](../app/service/diagnostics.go) → [RecordPatrol](../app/db/source_health.go) 使用同一条完成记录。SourceProbeTimeline 还原最近结果、历史成功时间及到期时间。[编辑表单](../frontend/src/views/sources/SourceFormModal.vue) 通过 UpdateSource 一次提交元数据和策略，replace_strategy 区分切回内置适配与保留旧值。地址、适配或高级配置实质变化时，[来源事务](../app/db/source.go) 同时重置巡检和增量水位，保留原目录与用户记录。SetSourceStrategy 兼容入口及单源导入同样执行失效。ErrPatrolSuperseded 只丢弃旧来源结果，其他工作继续。
- 手动全量由 [startManual](../app/collection/scheduler.go) 持有独立取消上下文，收尾经 collect:schedule-changed 刷新调度状态。单源定时保存失败时保留表单供重试。
- [MonitorRecovery](../app/source/health.go) 随应用运行，独立于采集调度开关。目录端点连续三次返回 404 或 410 可触发自动停用，期间采集成功会中断计数。满 24 小时在下一轮检查恢复，手动停用除外。停用和恢复经 SourceChanged 更新调度，由 source:health-changed 刷新 [来源列表](../frontend/src/stores/source.ts)。
- 小说和漫画的 [来源目录](../app/library/source_directory.go) 分开返回 searchState、searchRetryAt、checkRetryAt 和阅读证据。[useBuiltinSources](../frontend/src/reading/useBuiltinSources.ts) 在可见时按最早期限回读，离开时停止等待。搜索、手动抽检和维护共用 [RecordReadingAttempt](../app/db/reading_search_health.go)，按配置身份和发起顺序写入。

- 视频管理在 [Sources.vue](../frontend/src/views/Sources.vue)、[sources/SourceCard.vue](../frontend/src/views/sources/SourceCard.vue)、[stores/source.ts](../frontend/src/stores/source.ts)；后端经 [source façades](../app/service/facade_source.go)、[facade_source_admin.go](../app/service/facade_source_admin.go)、[facade_source_import.go](../app/service/facade_source_import.go) → [app/source](../app/source/)。分类还涉及 VideoTypes 与 sources／source_types／global_types。
- [SourceFormModal.vue](../frontend/src/views/sources/SourceFormModal.vue) 为本次创建预先分配来源标识，通过 `CreateSource` 回执或提交后的 `source:created` 事件确认创建，再由 `publishCreatedSource` 更新共享列表。确认失败或超时走强制回读，按同一标识确认 SQLite 已提交的行，重试沿用该标识。确认后关闭弹窗并定位新卡片，主动回读同步统计。卡片的回溯小时输入和单位作为一组，操作按钮按可用宽度换行，移动布局保留带标签的操作网格。桌面换行遵循 [Flexbox 多行布局](https://www.w3.org/TR/css-flexbox-1/#flex-wrap-property)。联查首页、搜索页、最近更新和播放页读取的源身份。搜索页保留自己的有效选择，原选择失效时回退到共享当前源。
- 采集和定时任务经 [facade_collect.go](../app/service/facade_collect.go)、[facade_scheduler.go](../app/service/facade_scheduler.go) → [collection](../app/collection/)／[collect](../app/collect/)；模式任务负责启停。删除、停用、改地址和导入后都要考虑在途采集、搜索、已有目录与缓存失效。
- 小说／漫画源入口在 [NovelSources.vue](../frontend/src/novel/views/NovelSources.vue)、[ComicSources.vue](../frontend/src/comic/views/ComicSources.vue) → [useBuiltinSources.ts](../frontend/src/reading/useBuiltinSources.ts)、[readingSources.ts](../frontend/src/api/readingSources.ts) → [source_directory.go](../app/library/source_directory.go)、[source_maintenance.go](../app/library/source_maintenance.go)、[quality](../app/library/quality/)。单源检测由 [sources.go](../app/library/sources.go) 的 `testResolvedSource` 记录各阶段，详情失败仍可沿搜索地址检查目录。空目录或仅有卷标题时停止内容探测并报告失败。质量、获取与多源搜索共用出站额度。searchPlans 跳过同配置仍在网络失败冷却的来源，保留其逐源失败状态。搜索请求取消传递到来源解析及结果入库。小说的整库章节观测仅在来源目录展示时汇总。
- 全局请求节奏设置在 [NetworkPolicyPanel.vue](../frontend/src/components/NetworkPolicyPanel.vue)、[network/requestPolicy.ts](../frontend/src/network/requestPolicy.ts) 与 [facade_settings.go](../app/service/facade_settings.go)；[netpolicy](../app/netpolicy/)、[netbudget](../app/netbudget/)、[outbound](../app/outbound/)、[netaddress](../app/netaddress/) 影响 collect／provider／proxy／download／douban。公网代理池设置与普通频率设置有不同生效时机，以 setter 和装配处为准。

联查重点：共享 sources 表中的模式过滤、启停／删除后的在途工作、来源身份和展示名称、网络权限、限流与冷却、私网图片与投屏边界。来源检测成功不等于搜索、目录、正文、图片或播放全都可用；候选详情与实际内容证据分开处理。

检索词：`source_key`、`LibrarySetSourceEnabled`、`RunSourceAction`、`StartCollect`、`NetworkGate`、`AllowPrivateNetwork`、`NETWORK_POLICY_KEY`、`outbound.SettingsKey`。具体供给和质量语义见[阅读质量基准](reading-source-quality-benchmark.md)及[请求通道](request-pipelines.md)。

## 下载任务与文件输出

- 详情发起下载，入口联查 [Detail.vue](../frontend/src/views/Detail.vue)、[Downloads.vue](../frontend/src/views/Downloads.vue)、[stores/download.ts](../frontend/src/stores/download.ts)；目录偏好还出现在 [SettingsBasicGroup.vue](../frontend/src/views/settings/SettingsBasicGroup.vue)。进度通过 `download:progress` 回到同一 store。VideoModeShell 挂载时复用初始化请求，先订阅再回读任务，期间收到的进度优先，退出视频模式释放订阅。单集首次提交不覆盖，后端返回 DOWNLOAD_DUPLICATE 后才请求用户确认。
- 后端 [facade_download.go](../app/service/facade_download.go)／[service/download.go](../app/service/download.go) → [download/engine](../app/download/engine/)；[download](../app/download/) 提供目录、执行和断点契约，[db/download_tasks.go](../app/db/download_tasks.go) 管理任务持久化，[files](../app/files/) 管理文件边界。确认覆盖后只清理残留分片，Checkpoint.Replacement 保存原文件长度和修改时间。finalizeDownload 在同步和核对完成后替换目标，未确认覆盖时由 publishNewDownload 拒绝同名目标。

联查重点：请求准入与持续传输的所有者、排队／暂停／恢复／取消、重启后任务状态、模式切换、关库前停止、断点与临时文件、改目录后的旧任务、删除来源或影片后现有任务的身份与输出策略。下载字节不是 HLS 播放缓存，不能互相代替容量和完成状态。

检索词：`useDownloadStore`、`download:progress`、`GetDownloadDir`、`downloadDirectory`、`Registry`、`Executor`、`checkpoint`。

## Key存储与备份恢复

- Key 定义在 [constants/cczj.ts](../frontend/src/constants/cczj.ts) 及同目录职责文件、[app/cczj/keys.go](../app/cczj/keys.go)；浏览器解码与防抖写在 [platform/storage.ts](../frontend/src/platform/storage.ts)、[debouncedWrite.ts](../frontend/src/platform/debouncedWrite.ts)。HTML 启动底色在前端模块初始化之前读取，独立执行环境需核对兼容值。
- 备份入口 [SettingsAdvancedGroup.vue](../frontend/src/views/settings/SettingsAdvancedGroup.vue) → [DataBackupPanel.vue](../frontend/src/components/DataBackupPanel.vue) → [facade_backup.go](../app/service/facade_backup.go) → [backup](../app/backup/) → [db/backup_snapshot.go](../app/db/backup_snapshot.go)、[backup_writer.go](../app/db/backup_writer.go)、[reading_backup.go](../app/db/reading_backup.go)。全量备份的 source_configs 和单源文件的 source_config 保存高级参数和定时配置；pending_install 和 download_dir 只留在本机。恢复阅读记录不写 reading_state_imports，浏览器旧值由 ReadingStateStore.Load 首次加载时合并。索引在有序迁移完成后建立。旧数据与 schema 提示还关联 [legacydata.go](../app/service/legacydata.go)、[schemanotice.go](../app/service/schemanotice.go) 和应用中的提示组件。
- SQLite 演进在 [migrations.go](../app/db/migrations.go)，浏览器旧阅读记录导入在阅读持久化链；WebView 资料选择在 [storagepaths/webview.go](../app/storagepaths/webview.go)。相同 Key 在不同资料目录或包身份下并不共享数据。

联查重点：读／写／删除／重置、动态身份、默认值、旧值导入和重试、恢复事务、内存 store 和缓存的后续处理、文件选择与分享、备份中的脚本信任边界。新增业务数据时明确是否进入备份及恢复流程；不要把常量集中定义误当作迁移完成。

检索词：具体 Key 原值及 `CCZJ` 字段、`GetSetting`、`SetSetting`、`ReadingStateLoad`、`BackupExport`、`BackupImport`、`BackupRestoreArchive`、`bootBackground`、`WindowsWebview`。

## 扩展包与动态入口

- 界面从 [ExtensionsPanel.vue](../frontend/src/components/ExtensionsPanel.vue)、[stores/plugins.ts](../frontend/src/stores/plugins.ts) 进入 [facade_plugin.go](../app/service/facade_plugin.go)／[app/plugin](../app/plugin/)；前端执行、注册与撤销在 [plugins/runtime.ts](../frontend/src/plugins/runtime.ts)、[registry.ts](../frontend/src/plugins/registry.ts)、[pendingWork.ts](../frontend/src/plugins/pendingWork.ts)。
- 权限和信任还涉及 [permissions.ts](../frontend/src/plugins/permissions.ts)、[trust.ts](../frontend/src/plugins/trust.ts)、[scriptTrust.ts](../frontend/src/plugins/scriptTrust.ts)、[api.ts](../frontend/src/plugins/api.ts)；拖入安装在 [dropInstall.ts](../frontend/src/plugins/dropInstall.ts)，内置包资源在 [app/plugin/builtin](../app/plugin/builtin/)。主题包、动效、设置分组、日志与诊断是这里的真实关联消费者。

联查重点：安装、启停、热更新、卸载时的 CSS／脚本／注册项／异步工作清理；面板已打开时取消注册、资源缓存、权限拒绝和信任重置；备份恢复不得自动授予脚本信任。动态入口不能只靠静态组件导入查找。

检索词：`readyPacks`、`syncPluginScripts`、`settingsTab`、`pluginSettingsTabs`、`RESERVED_SETTINGS_IDS`、`cczj.components`、具体扩展包 ID。契约见[扩展包规范](plugins.md)。

## 更新提示与后台下载

- 全局宿主 [UpdateModal.vue](../frontend/src/components/UpdateModal.vue) 在 [App.vue](../frontend/src/App.vue) 挂载，各模式共用；手动检查来自 [SettingsAboutGroup.vue](../frontend/src/views/settings/SettingsAboutGroup.vue)，条款确认来自 [LicenseGate.vue](../frontend/src/components/LicenseGate.vue)。自动检查由 [service/app.go](../app/service/app.go) 启动、[update/service.go](../app/update/service.go) 执行；Windows／Android 每次进程启动检查，iOS 保留商店安装流程。
- 启动更新事件遗漏时，UpdateModal 仅在前台且条款已确认时轮询 GetPendingUpdateInfo，退后台取消本次读取，恢复后沿用剩余次数，不影响应用持有的下载。暂时关闭只记录当前文档的 `dismissedVersion`，不写跳过 Key、不清除待提示结果；下次启动再次检查。仅显式 `IgnoreVersion` 持久写入 `CCZJ.SettingIgnoredVersion`，成功后撤销待安装安排并清理该版本下载展示。检查失败不等于没有更新，离线不能保证发现新版本。
- 下载与进度归 [stores/updateState.ts](../frontend/src/stores/updateState.ts) 和宿主请求所有，不因弹窗关闭停止。`update:download:progress` 经 [api/events.ts](../frontend/src/api/events.ts) 进入同一状态；后台浮窗在桌面／Android 显示连接、下载百分比／大小、速度、校验、完成和失败，点击重开详情，失败可沿原下载按钮重试。浮窗不使用会自动消失的通知计时器，移动端预留底部导航及安全区。
- 安装继续经过 [platform/updateInstaller.ts](../frontend/src/platform/updateInstaller.ts)，联查 Android 安装权限／取消恢复、桌面退出安装、跳过版本、新版本替换、模式切换和进程退出。Windows 正常退出时 [releaseBeforeClose](../app/service/lifecycle.go) 在任务结束后、数据库关闭前通过 [PrepareExitInstall](../app/update/service.go) 读取并消费安排。关库成功后才复核安装包并交接，重启保留安排。浮窗是应用内状态，进程被系统终止后不能保证继续下载或显示系统通知。

检索词：`startupCheckUpdate`、`StartupCheck`、`IgnoredVersion`、`dismissedVersion`、`backgroundVisible`、`downloadUpdateArtifact`、`update:download:progress`、`openAndroidUpdateInstaller`。

## 平台与原生能力

- Wails 升级同时核对 [go.mod](../go.mod)、[package.json](../frontend/package.json)、CLI、生成绑定、[prepare-android-runtime.mjs](../scripts/prepare-android-runtime.mjs) 与 [Android 构建](../build/android/build.ps1)；联查 JNI 结构化错误、取消交接、退出清理及移动装配。版本和验证范围见 [开发指南](development.md#依赖升级候选与兼容边界)。
- 运行环境先经 [api/runtime.ts](../frontend/src/api/runtime.ts) 初始化，再由 [platform/presentation.ts](../frontend/src/platform/presentation.ts) 和 [main.ts](../frontend/src/main.ts) 选择宿主；前端布局宽度不决定原生能力。
- 播放／阅读设备操作经 [api/mobilePlayer.ts](../frontend/src/api/mobilePlayer.ts)、[player/platform](../frontend/src/player/platform/) 和 [platform](../frontend/src/platform/)；Android 联查 [MainActivity.java](../build/android/app/src/main/java/com/wails/app/MainActivity.java)、[WailsJSBridge.java](../build/android/app/src/main/java/com/wails/app/WailsJSBridge.java)、[WailsBridge.java](../build/android/app/src/main/java/com/wails/app/WailsBridge.java)、[CczjPlayerDevice.java](../build/android/app/src/main/java/com/wails/app/CczjPlayerDevice.java)、[main_android.go](../build/android/main_android.go) 及 [service/mobile.go](../app/service/mobile.go)。
- 文件读取前端共用 [api/fileTransfer.ts](../frontend/src/api/fileTransfer.ts)，原生文件与分享继续查 [service/mobile_storage.go](../app/service/mobile_storage.go)、[service/share_ios.go](../app/service/share_ios.go)、[app/files](../app/files/)；导出展示由 [platform/diagnosticFiles.ts](../frontend/src/platform/diagnosticFiles.ts) 选择系统入口。桌面窗口能力在 [facade_window.go](../app/service/facade_window.go)／[window](../app/window/)。

联查重点：前端可见入口、能力声明、桥接签名、原生注册、权限和取消、Activity／文档生命周期、系统返回、亮度与全屏恢复。文件选择同时服务来源、备份、主题取色和字幕等功能；修改公共读取行为要逐项追踪。Android、iOS、Windows、浏览器替身的能力和验收结论分别处理。

检索词：`initializeRuntimeEnvironment`、`presentationProfile`、`isMobileRuntime`、`isIOSRuntime`、具体 bridge 方法名、`readFileDataURL`、`readFileText`、`prepareDeviceFullscreen`。平台工作流见 [Android](android.md)／[iOS](ios.md)。

## 错误日志与诊断

桌面和 Android 的普通播放及短剧由 `VideoPlayer`／`TsCacheLoader` 按播放器资源 ID 和媒体加载序号导出 `player_startup`。首片前每次加载最多记录八条清单请求，区分主／子清单、内存命中、响应缓存资格、失败及 WebView 重试；同源 HLS 代理在同一响应附带上游取响应头、读完整清单及重写耗时，带清单后缀时补充连接取得、等待首字节和连接尝试数。连接耗时包含连接池等待和建连，首字节计时从请求写完开始；各阶段不能与外层总耗时相加。首片来源和实际呈现时间一同导出。原生 HLS 与投屏使用各自的观测路径。

路由确认时长与视觉呈现分开：MobileRouteStage 为桌面和移动端的自动过渡记录 `visual_transition` 挂载、首次帧回调及完成／取消时长，移动端额外取一对相邻帧回调间隔，不连续轮询帧率。全局异常类型由 `session.ts` 的白名单确定，不导出错误文本；短剧空列表／本地读取失败等事件需要同步 `timeline.go.validKind`。核对正常、返回、快速取消及销毁后剩余回调，不能把路由导航成功当成动画流畅。

- 用户反馈经 [api/errors.ts](../frontend/src/api/errors.ts)、[response.ts](../frontend/src/api/response.ts)、[stores/error.ts](../frontend/src/stores/error.ts)、[ErrorToastStack.vue](../frontend/src/components/ErrorToastStack.vue)；后端错误映射在 [app/apperror](../app/apperror/)，操作身份与日志在 [app/operation](../app/operation/)／[app/applog](../app/applog/)。
- 诊断入口 [RuntimeDiagnostics.vue](../frontend/src/views/RuntimeDiagnostics.vue)、[DiagnosticsPanel.vue](../frontend/src/components/DiagnosticsPanel.vue)、[VideoDiagnosticsPanel.vue](../frontend/src/components/VideoDiagnosticsPanel.vue)、[ReadingDiagnosticsPanel.vue](../frontend/src/components/ReadingDiagnosticsPanel.vue)，以及 [mobile/plugins](../frontend/src/mobile/plugins/)；录制在 [diagnostics/recording.ts](../frontend/src/diagnostics/recording.ts) → [service/diagnostics_recording.go](../app/service/diagnostics_recording.go)／[diagnosticrecording](../app/diagnosticrecording/)。Android早期阶段由CczjStartupTrace在原生库加载前开始记录，异步有界写入applog目录的固定元数据JSONL，最多64事件／32KiB每次、保留最近4次；phase、pid、时间和写入/丢弃/失败统计不含地址和内容。startupPhase桥接承接前端startup.ts白名单阶段，ServiceStartup沿applog记录数据库／网络策略／插件／模式及完成阶段，按PID联查，不能以最后日志推断具体崩溃调用。记录可在崩溃尾部缺失，不把入队等同落盘；诊断包复用现有导出最多附带4个合规原生启动文件。导出经 [diagnostics_export.go](../app/service/diagnostics_export.go) 或 `ExportLogs` 生成应用私有文件。[DiagnosticSaveButton.vue](../frontend/src/components/DiagnosticSaveButton.vue) 和 [diagnosticFiles.ts](../frontend/src/platform/diagnosticFiles.ts) 供视频、阅读诊断和日志共用。Android 由 [CczjDiagnosticFiles.java](../build/android/app/src/main/java/com/wails/app/CczjDiagnosticFiles.java) 验证已完成文件，通过系统下载目录、旧系统文档选择器或分享交付，回报完成、取消和分类失败；[exportFeedback.ts](../frontend/src/diagnostics/exportFeedback.ts) 通过共用 Toast 打开导出目标，Android 用保存结果标识定位对应的原生 URI，Activity 退出停止写入并释放回调和 URI 映射。

- 元数据队列与控件／窗口错误监听在 [diagnostics/session.ts](../frontend/src/diagnostics/session.ts)，主装配在 [main.ts](../frontend/src/main.ts)，导航模板在 [router/index.ts](../frontend/src/router/index.ts)，请求／组合链在 [requestPipelines.ts](../frontend/src/api/requestPipelines.ts) 与 [requestChain.ts](../frontend/src/api/requestChain.ts)，错误提示在 [stores/error.ts](../frontend/src/stores/error.ts)。共同依赖不得反向引入 API 或 Pinia 造成启动循环。
- [DiagnosticSessionPanel.vue](../frontend/src/components/DiagnosticSessionPanel.vue) 供三种模式、桌面与移动宿主复用；日常开关需联查前后端 CCZJ Key、[facade_settings.go](../app/service/facade_settings.go)、启动恢复、录制状态、清空与迟到批次。
- 后端窗口／预算在 [timeline.go](../app/diagnosticrecording/timeline.go)，录制与非阻塞队列在 [recorder.go](../app/diagnosticrecording/recorder.go)，显式剖析在 [profiles.go](../app/diagnosticrecording/profiles.go)，操作观察在 [requests.go](../app/service/requests.go)。联查模式切换、应用退出、采样复用、原始文件轮转及失败文件排除。完整契约见 [诊断证据与轻量采集](development.md#诊断证据与轻量采集)。

联查重点：公开错误码、取消与失败的区分、重试行为、用户消息与诊断原因、记录中的模式／任务／请求身份、轮询停止及录制关闭、移动与桌面导出、元数据过滤、排队与丢弃统计、显式关联能力及独立时钟。开始／结束录制和普通导出不得隐式开启剖析；有数量提示不等于已经定位根因。改变请求或后台任务结构时检查诊断归属，不能继续将预览、取消或磁盘命中计作真实网络失败／吞吐。

检索词：`MarshalError`、`normalizeApiError`、`fromError`、`diagnosticMode`、`recordDiagnosticEvent`、`recordingStatus`、`recordTimeline`、`SubmitDiagnosticsEvents`、`GetDiagnosticsSession`、`CaptureDiagnosticsProfile`、`operation.Meta`、`retryAfterSeconds`。

## 更新与安装

- 入口在 [SettingsAboutGroup.vue](../frontend/src/views/settings/SettingsAboutGroup.vue)、[UpdateModal.vue](../frontend/src/components/UpdateModal.vue)、[stores/updateState.ts](../frontend/src/stores/updateState.ts)；安装适配在 [platform/updateInstaller.ts](../frontend/src/platform/updateInstaller.ts)。
- 后端 [app/update/service.go](../app/update/service.go) → [updater](../app/updater/)；Windows 交接在 [handoff](../app/handoff/)，Android 安装还要查上一节的桥接与 Activity。下载等待属于应用级工作，关联 `runHostRequest`、退出收尾与待安装状态。Windows 更新文件和回滚副本由 [update_storage.go](../app/updater/update_storage.go) 按 EXE 身份存放在 LocalAppData，旧版同目录的已校验包仍可恢复，启动收回同目录的孤立凭据、陈旧暂存和回滚副本。
- 正式版本发现同时读取 GitHub `releases/latest` 和 `main/version.json` 的 Raw／CDN／Gitee 镜像；预发布标签保留对应源码及版本清单，预发布源码合入主干后 `main` 继续提供稳定清单。`fetchReleaseContext` 拒绝 prerelease／draft，`fetchVersionInfoContext` 仅接收正式版本；`compareVersions` 保证 beta 可升级到同版本正式版。

联查重点：检查版本、下载、取消／恢复、校验、安装权限、重启、安装结果和回滚；关于页、弹窗和后台下载展示同一状态。安装包路径、WebView 资料身份与用户数据目录分别管理，不能因更新改名使用户数据看似丢失。流程见[发布与自动更新](releases.md)。

检索词：`DownloadUpdate`、`updateDownload`、`runHostRequest`、`pendingInstall`、`Install`、`handoff`，并从实际导出函数继续搜索调用方。

移动反馈相关链：App在theme.loaded后更新bootAppearance，SplashScreen恢复前使用启动缓存，避免默认主题覆盖缓存。主题编辑浮钮右侧与回顶部垂直错位；搜索历史仅编辑态保留删除热区。VideoPlayer 进度填充／缓冲缩放保留 translateY 居中。移动普通播放的贴底迷你进度仅在非全屏、播放中、控制栏隐藏且未锁定时显示，全屏过渡期间隐藏。短剧远端页已按来源分类筛选，useShortDramaFeed直接复用返回视频，减少重复推荐查询；本轮失败候选不立即重复详情请求。

弹幕与共享拨号：danmaku.Client保留超时／取消错误链，SafeDialContext在DNS校验全部地址后按剩余期限分配单地址尝试预算（最多3秒），防止一个不可达地址耗尽请求；TLS仍保留原主机名，SSRF规则不变。共享消费者包括HLS、图片、线路探测及阅读资源，原请求取消继续控制全链。该改动不证明平台网络或鉴权一定可达。
