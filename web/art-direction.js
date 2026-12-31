// 构图偏好只引导未指定的视觉选择；具体场景、动作、机位和画幅始终优先。
// composition-library.json 保存来源、样本、确认度和使用边界。
const autoSubjects = '动态重视动作线和运动空间，静物重视形体与留白，建筑重视透视和几何秩序。'
const autoBalance = '允许有依据的对称或偏置，不固定套居中、三分法或倾斜机位。'
const mossAutoComposition = `按题材构图：${autoSubjects}${autoBalance}`
  + '人物目光、接触状态与接触点只在动作段交代。构图段写焦点区域、主体与背景的明暗大形和观者视线路径。'

export const COMPOSITION_MODES = Object.freeze({
  auto: {
    label: '自动艺术构图',
    instruction: `按题材选择有意图的构图：人物互动重视视线与接触路径，${autoSubjects}说明焦点所在区域、主体与背景的明暗大形、视线如何在画面中流动；${autoBalance}`,
  },
  preserve: {
    label: '保留已有构图',
    instruction: '保留原有主体位置、景别、机位、画幅、遮挡和视线走向。用原有布局中的明暗层次、边缘控制、局部色彩与材质提升完成度，不重排画面。',
  },
  centered_symmetry: {
    label: '居中对称',
    instruction: '让主体沿画幅中轴建立左右呼应，利用场景已有的对称门窗、姿态、道具或明暗块面形成稳定焦点；中心区域承载主要动作，边缘用成对形状收束视线，保留自然的不完全对称细节。',
  },
  vertical_split: {
    label: '垂直分屏',
    instruction: '用接近画面中线的空间边界、光暗分区或两组成对主体建立左右对照；两侧各自保留清楚的轮廓与动作，分界处安排核心接触、目光或形状咬合，让画面在对照中形成一个完整事件。',
  },
  radial_focus: {
    label: '放射与汇聚',
    instruction: '把主体或叙事焦点放在汇聚中心，用场景已有的放射线、环形轨道、螺旋路径或透视边收束视线；中心保留清晰可读的轮廓，外围形状逐层展开，形成向心或旋转的观看路径。',
  },
  editorial_poster: {
    label: '杂志海报',
    instruction: '把画面组织成杂志内页、电影海报或宣传封面的平面秩序，用清楚的标题区、成组文字、几何色块和留边建立层级；人物与文字保持可读的大小关系，标题方向、基线和对齐方式服务主体姿态。',
  },
  collage_panels: {
    label: '拼贴分格',
    instruction: '将画面组织成两到多个清楚可读的画格、切片或照片块，每格保留独立的动作或空间，并用统一色温、边缘节奏或重复主体把各格连成同一主题；核心人物跨格出现时保持身份、服装和接触关系连续。',
  },
  framed_depth: {
    label: '框景纵深',
    instruction: '用场景已有的门框、窗框、拱券、枝叶或建筑开口形成近景边界，把核心动作放在中景的清楚区域，再以远景的方向、明度和尺度延伸空间；前景边缘服务遮挡和纵深，核心接触点保持完整可读。',
  },
  negative_space: {
    label: '偏置留白',
    instruction: '将主体放在明确的偏置位置，并保留大面积连续空域承载视线、动作方向或呼吸感；让主体轮廓、材质和细节在空域衬托下保持清楚，用少量辅助形状与明暗变化控制平衡。',
  },
  diagonal_force: {
    label: '对角动势',
    instruction: '让主体动作方向、道具或空间边线沿同一条对角轴延伸，以次要形体稳定重心，并在前进方向保留空间；对角线由可见动作、光带、道具或环境结构自然形成，关节、接触与透视保持真实。画面需要两条斜轴时可以形成 X 形交叉，让光带、肢体或道具在交点承担动作与视觉焦点；交叉线由可见结构自然形成，交点附近的主体轮廓与接触关系保持清楚。',
  },
  scale_contrast: {
    label: '尺度反差',
    instruction: '把主体与巨大形体、环境或符号的尺度差作为视觉重心。清楚呈现大形轮廓和它占据画面的比例，让较小主体承担尺度参照，并通过接触、朝向或明暗关系说明两者同处一个空间；大小关系服务叙事，透视与承重保持真实。',
  },
  edge_crop: {
    label: '边缘裁切',
    instruction: '让主体或关键动作有意越过画框，以局部、贴身裁切建立临场感；裁切边与主体的面部、手部、道具或动作方向咬合，画外方向承担视觉延伸，框内保留足够轮廓和接触信息说明正在发生什么。',
  },
  repeat_rhythm: {
    label: '重复阵列',
    instruction: '用人物、面孔、物件或形状的重复、等距、缩放或错位形成节拍，让阵列中的一处变化成为视觉焦点；统一朝向、间距或明暗建立节奏，各元素的身份、数量和接触关系保持清楚。',
  },
  horizontal_bands: {
    label: '横向层带',
    instruction: '用地面、水面、天空、桌面、台阶或明暗带建立横向层次，让主体跨越层带或由其中一条层带承托；各层带以尺度、色温或清晰度形成前后关系，横向边界服务主体位置和动作。',
  },
})

export const COMPOSITION_ALIASES = Object.freeze({
  diagonal: 'diagonal_force',
  framing: 'framed_depth',
  scale: 'scale_contrast',
  crop: 'edge_crop',
  repeat: 'repeat_rhythm',
  bands: 'horizontal_bands',
})

export function resolveComposition(value) {
  if (Object.hasOwn(COMPOSITION_MODES, value)) return value
  if (Object.hasOwn(COMPOSITION_ALIASES, value)) return COMPOSITION_ALIASES[value]
  return null
}

export function isCompositionMode(value) {
  return resolveComposition(value) !== null
}

// 只替换系统侧仍在提供的重复说明。不能只检查标题：自定义规则可能保留标题而改掉正文。
const contactAnchors = ['保留用户要求的全部协调动作', '物体哪一处和接触关系', '不强加落地',
  '肩经肘连到腕与手', '髋经膝连到踝与足', '同一人物的手与脚各只写一次', '不枚举指节']

function contactLines(args, mode, plan) {
  const intent = args.mossChecks?.contact
  if (mode === 'gen' && plan?.family === 'moss' && args.familyKind === 'NL+layout' && !args.bboxStyle
      && !plan.layoutIndependent && (intent === 'single' || intent === 'handoff')) {
    const shared = (plan.rulePlan || []).filter(r => r.source === 'shared:anatomySpatialDiscipline' && r.decision !== 'trim')
    if (contactAnchors.every(anchor => shared.some(r => r.text.includes(anchor)))) {
      const visible = '人物或动物存在时，只写影响动作的可见姿态和接触。'
      const support = '有支撑时写清支撑处、落脚点与重心；完整肢体按系统要求合写一次。不可见处不猜，出画交代裁切或遮挡；不靠藏手、裁脚或限制动作数量规避。保留指定的局部特写与非现实结构。'
      if (intent === 'handoff') {
        return [visible
          + '动作段先写递方把何物递向谁、哪只手持何处，再写接方哪只手伸向或触及同一物体何处。'
          + '若两端功能有别，接哪端就让哪端朝向接方；指定的反握、跨越接取或转动优先。'
          + '同物未必同握点。按原意区分将接、初触和接稳，伸手不等于握稳。'
          + '协调动作同一帧，关系各写一次。构图不复述或改变动作、接触与朝向。借物件走向、双方间距或背景明暗引导视线，手势各自可辨。'
          + support + 'notes 以递方、接方标明用手，不凭站位推断，不补正文外细节。']
      }
      return [visible
        + '单手持物时，先写谁用哪只手接触物体哪一处。另一只手可见时，保留它原有的任务，或按原意写清它相对握持点的独立位置，不补第二只握持手。'
        + '把协调动作放在同一帧，每个关系写一次，构图不复述或改变接触。' + support]
    }
  }
  return [
    '人物或动物存在时，只为可见且影响动作的部位写清姿态、承重和接触：哪只手持什么、手与物体怎样接触、肢体归属谁、脚或身体由哪里支撑；同一瞬间的动作要物理协调。握持时具体到道具的接触位置，支撑时写清哪只脚踩在哪里、重心落在哪侧；把必要关系合在同一帧中，每个关系只写一次。不用藏手、裁脚、限制动作数量来回避困难；保留用户明确要求的非现实结构。',
    '【肢体链条与末梢精度】画内有完整人物时，用一次整体锚点交代双臂自肩经肘连到腕与手、双腿自髋经膝连到踝与足，关节连续、无悬空断口；不因怕画坏而整段省略手或脚，出画时说明是景别裁切还是遮挡。同一人物的手与脚各只写一次，写清归属、接触面与承重即可；未指定局部特写时不拆解指节、指甲等末梢细分词元。手脚不可见时不猜测；无人画面不加人体词。',
  ]
}

function mossCaptionDirection(systemParagraphs) {
  const roles = systemParagraphs
    ? '【MOSS 段落衔接】简短场景可合并后两段。主体介绍不预设握持或接触。有动作时，姿态、握点、手势、接触状态和物件朝向只在动作段交代一次。'
      + '构图沿用既定关系，借主体间距、空间层次和留白把观者视线引向焦点；引导线只表示观看路径，不决定实际位置或接触点。'
      + '光色写清光源方向、已有材质受光差异与整体色调，不新增动作或改变空间关系。'
    : '【MOSS 主体与关系优先】普通场景默认完整英文画面描述，按视觉职责分 2–4 个自然段（复杂群像或多层空间可至 5 段，极简特写可 1–2 段），段间在 JSON 的 positive 字符串内写入 \\n\\n（空行）分隔：第 1 段定调媒介画幅、主体身份数量与外层可见闭合服饰；第 2 段绑定关键动作、左右手/物体接触面、承重支撑与视线；第 3 段组织主体位置、前中后景空间关系与构图留白；第 4 段写有来源的光源方向、已有材质受光差异与整体色调（简短场景可将后两段合并）。'
  return roles + '详略只深化既有或场景必需元素的剪裁、纹理、空间与光色，严禁为凑段落新增未要求的道具、装饰、人物或特效；用户明确要求展开时把既有维度的视觉细节写足，不得压回一两句。同一事实只写一次，不为高级感逐个展开头、手、脚、镜头参数和材质自检表。'
}

export function qualityDirection(args = {}, mode = 'gen') {
  const key = resolveComposition(args.composition) || 'auto'
  const selected = COMPOSITION_MODES[key]
  const promptPlan = args.promptPlan && typeof args.promptPlan === 'object'
    && (args.familyKind === 'NL+layout' || args.promptPlan.family === 'moss')
    ? args.promptPlan : null
  const scene = String(promptPlan?.scene || 'unknown')
  const nonHumanScene = scene === 'no-person' || scene === 'still-life'
  const lines = [
    '【画面精度与艺术设计】明确的身份、数量、服装、动作、左右手、物体、遮挡、镜头、画幅、光源和原有媒介优先于任何增强偏好；触发词原样保留。',
    ...contactLines(args, mode, promptPlan),
    '【覆盖、透光与可见形态】画面涉及包覆、透明或半透明介质、前后遮挡时，将覆盖物、被覆盖部位或物体、覆盖范围、已知透光程度和最终可见形态绑定在同一处局部描述。写清表面、透过介质可见的内容及开口处露出的内容各自的层次，必要时明确外层材质在该处的连续性。仅对本次场景中有依据且影响画面的关系应用此规则。',
    '透光程度和厚薄以用户设定或可观察信息为准，未明确的属性保留未指定状态。薄且半透明的贴身织物可表现布料下柔和的轮廓与透出的色调，表面纹理与高光归属外层织物。不透明覆盖区域按可见的外层形状、褶皱、压痕或投影表达，细节以实际可见程度为限；不透明完整包覆处只描写外层闭合物，不点名其下完全不可见的末梢细分部位，更不在正向写“未露出某部位/无某物”以免反向激活该词元。保留指定颜色、材质、印花、网孔、破损、开口、透明效果和非现实设定。',
    '被覆盖对象的形态随覆盖关系一起表达，精简时保留覆盖范围、内外层次与可见程度。用正向描述写出正确的可见状态，按当前族格式表达必要关系。',
    '标签与正文统一采用实际的覆盖状态。透过布料可见的皮肤或轮廓仍属于被包覆区域，裸露描述仅用于开口或边缘外实际露出的区域。足部完整包覆时，标签围绕覆盖足部的衣物与材质建立锚点，半透明或贴身可辨时正文写覆盖下的整体轮廓，不透明闭合鞋靴则只写鞋面、鞋底与前端闭合廓形（如 rounded fronts / enclosed uppers / flat soles），避开与人体末梢同形的鞋头英文词并省略内部不可见末梢名词。提交前交叉核对标签和正文的覆盖范围、露出区域与透光描述一致。',
  ]
  const recompose = mode === 'reverse' && args.bboxStyle && args.fit === 'recompose'
  if (mode === 'reverse') {
    lines.push(recompose
      ? '本次为智能重构图：按目标画幅重新安排各主体的位置、大小和留白。保留内容、数量、姿势、接触遮挡、光色、文字与风格，不拉伸主体。'
      : '本次为忠实反推：准确还原可见构图、色块、光照、材质、姿态和遮挡；不设计新机位、不重新布光、不补隐藏手脚，也不根据构图偏好重排原图。')
    lines.push('反推的覆盖关系仅依据图像中可辨认的信息或已有反推结果，无法判断的内部形态与透光程度保留未指定状态。')
  } else if (mode === 'iterate') {
    lines.push('本次为局部迭代：仅在反馈要求的范围内改善。未被要求改动的构图、动作、接触关系、材质和媒介保持；只有反馈要求重新构图时才重新设计，不能因默认增强而重排上一版。')
    lines.push('覆盖关系的实质调整以本轮反馈为范围。')
    lines.push('保留画面设定允许精简重组文字；每轮产出完整最终状态，直接替换已经修正的表述并合并同义标签、接触与光影句。正向写正确的可见状态，不把历轮反馈逐条追加进正文，不靠重复否定第二套衣物等清单制造唯一性。')
    if (key !== 'auto') lines.push(`反馈允许改变构图时采用「${selected.label}」：${selected.instruction}`)
  } else {
    // 沿用普通 MOSS 分段判断，不依赖交接识别：已接稳或明确共握也要区分人物目光与观看路径。
    const separateAction = mode === 'gen' && key === 'auto' && args.systemParagraphs && !nonHumanScene
    const focusCue = separateAction
      ? '按需求选定动作、物件或文字所在的区域，不另述动作。写清哪一块最醒目，已有轮廓、物件走向、留白或背景明暗如何把观者视线引向那里，哪些细节退居背景。'
      : '先从需求中确定观者第一眼要看见的动作、物件或文字。用场景已有的轮廓、视线、留白或相邻明暗衬托它，'
    lines.push(`构图偏好「${selected.label}」：${separateAction ? mossAutoComposition : selected.instruction}`)
    lines.push(focusCue + '再决定次要区域哪些边缘、纹理或反差可以收弱。群像、图案与均衡构图可以用呼应和重复组织观看顺序。')
    lines.push('让光色与材质服务这个选择。写清光来自哪里、落在哪个表面、形成什么可见差异。例如窗光在釉面留下窄亮边，在木面渐渐散开。按题材选有效的关系；单色、漫射光、平涂或低对比画面沿用自身的明度、形状和边缘语言。示例中的物件、光源和配色仅用于解释。')
  }
  if (promptPlan) {
    const intensity = ['base', 'balanced', 'emphasis'].includes(promptPlan.intensity)
      ? promptPlan.intensity : 'balanced'
    lines.push(intensity === 'base'
      ? '【艺术强度：base】只完善用户已经指定的主体、关系、构图、光色与材质，不主动添加新道具、特效、装饰、画师或泛化评价词。'
      : intensity === 'emphasis'
        ? '【艺术强度：emphasis】在已有设定内加强主次、光色层次与材质差异；不得新增用户未要求的对象、画师、特效或改变构图事实。'
        : '【艺术强度：balanced】适度强化已有构图、光色与材质层次；不新增用户未要求的对象、画师、特效或改变构图事实。')
  }
  const framing = '景别必须容纳用户要求看见的部位：全身或双脚完整入镜时，不同时写半身/特写；只拍头肩时不追加画外腿脚。'
  const optics = '画面只保留彼此兼容的焦距、透视与景深描述。'
  if (promptPlan) lines.push(framing, optics)
  else lines.push(`${framing}${optics}`)
  lines.push(args.familyKind === 'tag'
    ? '本族只输出短标签：用模型熟悉的动作主锚点与必要的左右接触关系，保留服装、景别和核心构图。覆盖关系优先选模型熟悉的关系标签，相关材质、覆盖范围与可见程度用相邻短标签表达。一个含义选择最明确的写法，不叠加同义镜头、站姿、承重、可见手脚和道具单数标签；手足各只写一次整体锚点，不重复同一手足事实；删泛词与重复材质词，不把自检目录全部抄成标签，不混入散文，不自创长句标签。'
    : args.bboxStyle
      ? '将最关键的接触与覆盖关系写进对应元素的 item.caption，构图、光色、媒介归入 summary.caption。描述用完整英文短句，保留画内原文。'
      : (mode === 'reverse' && args.familyKind === 'NL+layout' && !args.allowLayout)
        ? '将最关键的接触与覆盖关系、构图和光色选择写进正向正文，覆盖关系在自然语言段用完整短句绑定到对应主体；不要输出 Layout JSON 或 [bbox:...] 坐标。只写本次画面需要的关系。'
        : '将最关键的接触与覆盖关系、构图和光色选择写进正向正文，用当前族要求的标签/散文/Layout 表达。覆盖关系在自然语言段用完整短句绑定到对应主体，在 Layout 中写进对应 item 的描述。只写本次画面需要的关系。')
  if (args.familyKind === 'tag+NL') {
    lines.push('【Anima 精简与动作锚点】第一行用短标签前置主体身份、人数、服饰和关键动作，保留触发词与媒介；通常 8–16 个有信息量的锚点，明确设定较多时允许增加。标签里的静态事实不逐项复述；真换行后 2–3 句正文依次补充动作接触与连续姿态、构图和媒介内的光色。普通场景优先约 180–240 token，复杂关系可至 300；不为凑长度加天气、道具或背景清单，精简不能丢用户指定信息。')
    lines.push('【Anima 动态人物】把同一人的头颈与躯干朝向、手臂归属、腿的前伸/后弯及承重状态合并为一帧可成立的动作。全身动态需要容纳完整轮廓；只按用户要求及可见信息决定面部朝向，不擅自加后仰、扭颈、低机位或极端透视来制造动势。跳跃明确脚与地面的间隙，站姿保持接地；手持物只写必要接触，不逐根安排手指，不靠裁切或藏手规避；手足各只写一次整体锚点，不重复同一事实。')
  } else if (args.familyKind === 'NL+layout') {
    if (args.bboxStyle) {
      lines.push(mode === 'reverse' && !recompose
        ? '【MOSS Layout】按图中实际可见的位置和遮挡标注各元素，不重新设计构图。'
        : '【MOSS Layout】按需求与构图偏好安排各元素，框的位置、尺度与空间描述必须一致；不要把框画成边框。')
    } else {
      if (mode === 'iterate') lines.push('本次 MOSS 局部迭代保留上一版的 caption/tag/Layout 形态和未指定修改的文字、位置与关系；只有反馈要求切换形态或重新布局时才改变。')
      lines.push(mossCaptionDirection(args.systemParagraphs))
      if (mode === 'reverse' && !args.allowLayout) {
        lines.push('【MOSS 形态与媒介】本次未启用 bbox / Layout，直接写普通英文画面描述，不输出 JSON Layout 或 [bbox:...] 区域段。水彩以纸纹、洗色和边缘虚实表达，摄影以真实表面响应表达；不擅自加塑料皮肤、湿亮布料或 3D 渲染。用户提供的触发词保留，若与媒介明显冲突在 notes 说明，不编造未知 LoRA 设置。')
      } else {
        lines.push('【MOSS 形态与媒介】只有用户要复用标签时用 tag 串；文字精确落位、多元素位置约束或分格排版才用 Layout，普通多人或细节丰富不等于必须 Layout。全局风格放 summary.caption，各人物/道具关系绑定到对应 item，不把手指当独立 bbox；坐标不决定握持关系。水彩以纸纹、洗色和边缘虚实表达，摄影以真实表面响应表达；不擅自加塑料皮肤、湿亮布料或 3D 渲染。用户提供的触发词保留，若与媒介明显冲突在 notes 说明，不编造未知 LoRA 设置。')
      }
    }
  } else if (args.familyKind === 'NL') {
    lines.push('自然语言先交代主体与关键动作接触，再交代构图，最后交代光色和材质；同一个事实只写一次。把人物位置、视线或动作线合并成简洁的空间描述，不围绕头、手、脚反复绕行，不把手指握法、镜头参数和全部材质自检项展开成清单；手足各只写一次整体锚点，不重复同一事实。')
  }
  lines.push('输出格式要求只控制结构，不属于画面内容：caption、Layout、prompt 等写作词不要混入正向正文，除非它们本来就是用户要求画出的文字。')
  lines.push('提交前自检并消除互斥景别、左右手错配、道具复制、人物特征串联、错误承重、覆盖层次混淆、光影方向冲突和媒介漂移。正向只写正确可见状态，不堆叠「高级感/艺术感/电影感/完美人体」评价词。notes 用至多三条简短中文说明实际构图、动作接触或材质选择，不承诺消除出图畸形。')
  if (!promptPlan) return lines.join('\n')
  const humanOnly = /人物或动物存在时|肢体链条与末梢精度|人体词|足部完整包覆|不透明闭合鞋靴|景别必须容纳用户要求看见|【Anima 动态人物】/
  const genericBase = /^让光色与材质服务这个选择。/
  return lines.filter((line) => {
    if (nonHumanScene && humanOnly.test(line)) return false
    if (promptPlan.intensity === 'base' && genericBase.test(line)) return false
    return true
  }).join('\n')
}
