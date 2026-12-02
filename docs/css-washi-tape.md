# CSS 纸胶带 Skill：安装与使用

`css-washi-tape` 是一个标准 Agent Skill，让编码 agent 用 HTML/CSS 绘制柔和半透明、带细微撕边和褶皱高光的纸胶带。支持格纹、条纹、波点、换色，以及胶带贴在便签上的组合，可用于独立页面或已有项目。

技能包含绘制规则、可复用 CSS、原版展示页和参考图，使用时无需运行记忆手帐应用。以下安装和调用方式以 Codex 为例。

![纸胶带样册：上方按色系展示胶带，下方展示纸卡搭配](images/washi-tape-showcase.png)

## 安装到 Codex

1. 在[本仓库](https://github.com/AnselKocen/pls_collect_my_task)页面点击 **Code → Download ZIP**，下载并解压后找到 `skills/css-washi-tape/` 文件夹。
2. 将**整个 `css-washi-tape` 文件夹**复制到下列一个位置，保留其中的 `SKILL.md`、`assets/`、`references/` 等文件。
3. 新开对话检查技能是否出现；若仍未识别，重启 Codex 后再试。已识别到该技能时无需重复安装。

| 使用范围 | 安装后的目录 |
| --- | --- |
| 当前用户的各个项目 | `~/.agents/skills/css-washi-tape/` |
| 仅当前项目 | `<项目根目录>/.agents/skills/css-washi-tape/` |

如果目标位置已有同名文件夹，先确认是否已经安装，避免覆盖已有修改。也可以参阅 [Codex 官方本地技能说明](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)。

## 在新对话里使用

在 Codex 中，把下面任意一句直接发给 agent。`$css-washi-tape` 用于明确指定这项技能，其余部分正常描述想要的页面即可。

**做一个新页面：**

```text
$css-washi-tape 帮我做一个读书摘记页面，包含四张便签，用不同颜色和花纹的纸胶带固定，保留柔和的纸张质感。生成可以直接打开的 HTML 文件。
```

**复刻原版展示页：**

```text
$css-washi-tape 做一个胶带展示页，保持自带样册的布局：上方按色系展示胶带，下方展示纸卡组合。
```

**用在已有项目里：**

```text
$css-washi-tape 给当前项目的读书卡片加薄荷绿色格纹胶带，贴在卡片上沿，配合现有页面调整大小，手机上也能正常显示。
```

也可以直接说“做几张用纸胶带固定的手帐便签”，由 Codex 根据技能描述判断是否调用。想明确使用这项技能时，写出 `$css-washi-tape` 更确定。其他支持 Agent Skills 的工具，请按各自的安装和调用方式使用。[官方调用机制说明](https://learn.chatgpt.com/docs/build-skills#how-codex-uses-skills)

## 查看样册与代码

下载后，用浏览器打开 [原版展示页](../skills/css-washi-tape/assets/preview.html)，即可查看按色系排列的胶带和纸卡搭配；无需启动服务。GitHub 文件页显示的是源码，需先下载到本机再打开 HTML。

- [SKILL.md](../skills/css-washi-tape/SKILL.md)：技能入口、适用场景与工作方式。
- [可复用 CSS](../skills/css-washi-tape/assets/tape.css)：可调颜色、花纹、大小和角度的实现。
- [绘制规则](../skills/css-washi-tape/references/design.md)：分层画法、配色与集成说明。
- [参考图](../skills/css-washi-tape/assets/preview.png)：原版展示页的视觉参考。

## 许可

技能沿用项目的 [LICENSE](../LICENSE)，其中包含非商业使用条款。
