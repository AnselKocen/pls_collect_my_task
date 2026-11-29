/* Offline service adapter for the generated demo. The application UI is copied
 * unchanged from public/; no request handled here can reach a server or a CLI. */
(function () {
  'use strict';
  const KEY = 'memo-journal:offline-demo:v1';
  const RUNNER_KEY = KEY+':runner';
  const SERVICE = 'memo-journal-offline-demo-v1';
  const VERSION = 1;
  const CONTENT_REVISION = 2;
  const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const uid = () => crypto.randomUUID();
  const iso = () => new Date().toISOString();
  const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  const dayAgo = days => { const date = new Date();date.setDate(date.getDate()-days);return date; };
  const sampleTime = (days,index) => {const date=dayAgo(days),start=new Date(date);start.setHours(0,0,0,0);date.setTime(Math.max(start.getTime(),date.getTime()-(index+1)*60000));return date.toISOString();};
  const pause = time => new Promise(resolve => setTimeout(resolve,time));
  const parameters = new URLSearchParams(location.search);
  const configuredDelay = Number(window.__MEMO_DEMO_DELAY__ ?? parameters.get('demoDelay') ?? 650);
  const delay = Number.isFinite(configuredDelay) ? Math.max(20,Math.min(10000,configuredDelay)) : 650;
  const names = {cc:'Claude Code',codex:'Codex',codebuddy:'CodeBuddy'};
  const habits = [
    '读两页喜欢的书','用一句话记录今天的心情','出门观察一种植物','用两分钟整理桌面','写下今天最想完成的一件事',
    '给自己倒一杯温水','把手机放远专注五分钟','睡前准备明天的衣服','记录一个突然冒出的灵感','饭后慢慢散步十分钟',
    '向朋友表达一次感谢','给喜欢的句子做个记号','把一个大任务拆成三步','站起来舒展肩颈','留意窗外天空的颜色',
    '为今天完成的小事打个勾','关掉一个不需要的通知','收好一件用完的物品','为自己准备一份早餐','听一首歌时只听音乐',
    '记下一件值得期待的事','用五分钟练习一个新技能','把明天的第一步写下来','照顾一下身边的绿植','为常用物品找到固定位置',
    '读完一小节后合上书回想','对自己说一句鼓励的话','主动问候一位老朋友','回顾今天最开心的瞬间','睡前给自己留十分钟安静'
  ];
  const themeHabits = {
    health: [
      '换上舒服的鞋出门走一小圈','久坐后起身活动一下','把明天散步的时间写下来','尝试一段轻松的拉伸','记录运动后的心情',
      '给水杯加满水放在手边','吃饭时慢一点感受味道','留意这一餐的饱足感','为自己准备一份喜欢的蔬菜','认真吃一顿不看屏幕的饭',
      '提前想好明天的早餐','写下今天身体舒服的时刻','运动前整理好随身物品','和朋友约一次户外散步','找一条喜欢的步行路线',
      '在日历上记一次轻松活动','睡前收好手机和充电线','给今晚留一段放松的时间','记录今天精神最好的时段','把卧室整理得舒服一点',
      '关注体能和心情的一点变化','写下一个不以体重衡量的进步','准备一套方便活动的衣服','选择一个自己喜欢的运动','给运动后的自己一点休息',
      '出门感受阳光和空气','回顾本周最容易坚持的行动','把健康目标拆成今天的一小步','和身体疲惫时的自己和解','为今天照顾身体的小事打勾'
    ],
    study: [
      '打开书先读完一小节','用自己的话解释一个概念','回忆昨天学到的一件事','把一个难点写成问题','给今天的学习选一个小目标',
      '复习三张旧知识卡片','默写一个容易忘记的单词','把新知识连到一个生活例子','合上书回想三个关键词','完成一道基础练习题',
      '把错题的原因写成一句话','给笔记加一个清楚的标题','用五分钟整理课程材料','读一段短文并说出大意','给重要概念画一张小图',
      '把大作业拆成三个小步骤','先处理一个最容易的疑问','为不懂的地方做一个记号','用一句话总结今天的章节','向同伴讲清一个知识点',
      '整理一次学习环境','开始前把手机调成安静','为下一次复习约一个时间','对照答案检查思路而非分数','换一个例子验证自己的理解',
      '练习用英语描述身边的物品','读完后写下一个新问题','记录这周已经学会的内容','把收藏的资料读完一页','收尾时写好明天从哪里继续'
    ]
  };
  const topicPatterns = {health:/运动|健康|减肥|体重|健身|散步|走路|饮食|体能|跑步|锻炼|减脂/,study:/学习|读书|阅读|英语|单词|考试|复习|课程|编程|知识|课本|学业/};
  function inputTopic(input={}) {
    const text=[input.wish,input.purpose,input.effort,input.text,input.sourceName].filter(Boolean).join(' ');
    return topicPatterns.health.test(text) ? 'health' : topicPatterns.study.test(text) ? 'study' : 'daily';
  }
  function memoTopic(memo,scopeTags=[]) {
    const scoped=scopeTags.filter(t=>memo.tags.includes(t)).join(' '),tags=memo.tags.join(' ');
    if(topicPatterns.health.test(scoped))return 'health';
    if(topicPatterns.study.test(scoped))return 'study';
    if(topicPatterns.health.test(tags))return 'health';
    if(topicPatterns.study.test(tags))return 'study';
    const number=Number(memo.id.replace('demo-memo-',''));
    if(number===1 || number===2)return 'ideas';
    if(number===3 || number===5)return 'life';
    if(number===4 || number===6)return 'reading';
    const topic=inputTopic({text:[memo.content,...memo.tags].join(' ')});
    return topic==='daily' ? 'life' : topic;
  }
  function selectFrom(data,params={},range=null) {
    const tags=params.tags || (params.tag ? String(params.tag).split(',') : []);
    return data.memos.filter(m=>(!tags.length || m.tags.some(t=>tags.includes(t))) && (!params.from || localDay(new Date(m.createdAt))>=params.from) && (!params.to || localDay(new Date(m.createdAt))<=params.to)
      && (!range || (m.createdAt>=range.start && m.createdAt<range.end)));
  }
  function dailySummary(memos,range,preset=false) {
    const labels=preset
      ? {ideas:'手帐构想',life:'生活待办',reading:'阅读笔记',health:'运动饮食',study:'英语与复习'}
      : {ideas:'创作灵感',life:'待办安排',reading:'阅读回顾',health:'健康计划',study:'学习进度'};
    return [[range.from,'昨天'],[range.date,'今天']].map(([date,day])=>{
      const [year,month,number]=date.split('-').map(Number);
      const topics=[...new Set(memos.filter(m=>localDay(new Date(m.createdAt))===date).map(m=>memoTopic(m)))];
      const text=topics.length ? `${day}${preset ? '记录了' : '整理了'}${topics.map(topic=>labels[topic]).join('、')}。` : '暂无记录';
      return `· ${year}年${month}月${number}日，${text}`;
    }).join('\n\n');
  }
  function updateDailyFormat(data) {
    const digest=data.suggestions.dailyDigest,text=digest?.summary;
    if(typeof text!=='string')return data;
    const preset=text.startsWith('昨天和今天的便签，记录了正在关心的几件事。');
    const oldGenerated=text.startsWith('最近的记录已经整理好，可以从今天的一小步继续。')
      || text.startsWith('昨天，记录里留下了阅读和习惯养成的想法：');
    if(preset || oldGenerated){
      const range=/^\d{4}-\d{2}-\d{2}$/.test(digest.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(digest.date || '') ? digest : period('daily-digest');
      digest.summary=dailySummary(selectFrom(data,{tags:digest.tags || []}),range,preset);
    }
    return data;
  }
  function digestFixture(data,action,params={},preset=false) {
    const range=period(action),memos=selectFrom(data,params,range),weekly=action==='weekly-digest',topics=new Set(memos.map(m=>memoTopic(m,params.tags)));
    const sections=[];
    if(topics.has('ideas'))sections.push(preset ? '灵感记录里留下了手帐工具的构想：纸张、胶带和陪伴的小猫，让记录有了自己的样子。' : '手帐创作可以从最小的可用页面继续：先记录灵感，再慢慢打磨让人想每天打开的小细节。');
    if(topics.has('life'))sections.push(preset ? '生活待办已经写进便签，取快递、买东西和拆分任务，都可以从一件容易的小事开始。' : '生活待办适合逐件处理。把今天最容易完成的一件事挑出来，给忙碌的一天留一点余地。');
    if(topics.has('reading'))sections.push(preset ? '阅读与每周回顾互相连接，把喜欢的句子变成一张可以行动的小卡片。' : '阅读后的回顾让想法有机会留下来：记一句有感触的话，再安排一次轻松的回看。');
    if(topics.has('health'))sections.push(preset ? '运动和健康是另一条清楚的线索：散步、规律吃饭和照顾作息，比盯住体重数字更值得记录。减肥计划也可以先关注身体的感受和容易坚持的小行动。' : '健康计划可以继续落在生活细节里：选喜欢的运动、慢慢吃一顿饭、记下精神和体能的变化。把减肥目标拆小，关注自己照顾身体的过程。');
    if(topics.has('study'))sections.push(preset ? '学习记录围绕英语、复习和知识整理展开。与其一次学很多，不如每天复习一点，用自己的话说明白一个概念。' : '学习的下一步是把输入变成回忆和练习：复习旧卡片、解释一个知识点，再记下仍然想问的问题。');
    const summary=weekly
      ? memos.length ? `${preset ? '这一周，记录慢慢连成了几条线索。' : '回看本周，可以沿着这些小方向继续。'}\n\n${sections.join('\n\n')}` : '本周暂无记录。'
      : dailySummary(memos,range,preset);
    return {...range,summary,tasks:memos.length ? ['挑一件最容易的小事开始',...(topics.has('health') ? ['给喜欢的轻松活动留一点时间'] : []),...(topics.has('study') ? ['用自己的话复述一个新知识'] : []),'留十分钟回顾自己的记录'] : [],empty:!memos.length,tags:params.tags || [],tagTrends:Object.fromEntries(data.settings.tags.map(t=>[t,memos.filter(m=>m.tags.includes(t)).length])),coverage:coverage(memos,params,range),generatedAt:iso()};
  }
  function graphFixture(data,params={},preset=false) {
    const memos=selectFrom(data,params),definitions={
      ideas:{title:'灵感与创作',summary:preset ? '把零散创意记下来，构想温馨的手帐体验。' : '从一条灵感出发，试着完成一件小作品。'},
      life:{title:'生活的小步',summary:preset ? '生活待办与任务拆分，都在寻找容易开始的一步。' : '把待办排成轻松的小步骤，给一天留出余地。'},
      reading:{title:'阅读与回顾',summary:preset ? '记录喜欢的句子，再用回顾让想法留下来。' : '用阅读、行动和回看，串起自己的记录习惯。'},
      health:{title:'运动与健康',summary:preset ? '散步、饮食和作息一起组成温和的健康计划，关注身体感受与可持续的小行动。' : '从喜欢的运动和日常照顾出发，把健康与减肥目标放进容易坚持的生活节奏。'},
      study:{title:'学习与成长',summary:preset ? '英语复习、知识整理与主动回忆，让学习一点点积累。' : '把知识变成自己的表达，再用短练习与复习巩固理解。'}
    };
    const seedLabels=preset ? ['灵感随记','手帐构想','生活待办','阅读卡片','拆分任务','周末回顾','轻松散步','规律吃饭','健康记录','英语学习','知识笔记','复习安排'] : ['创作起点','温馨体验','从小事开始','读后行动','最小下一步','回看与整理','喜欢的运动','慢慢吃一餐','照顾身体','主动练英语','解释知识点','安排小复习'];
    const clusters=[],nodes=[],edges=[];
    memos.forEach((memo,index)=>{
      const topic=memoTopic(memo,params.tags);let cluster=clusters.find(c=>c.id===topic);
      if(!cluster){cluster={id:topic,...definitions[topic],memoIds:[]};clusters.push(cluster);}
      cluster.memoIds.push(memo.id);const number=Number(memo.id.replace('demo-memo-',''));
      const originalTopic=[1,2].includes(number) ? 'ideas' : [3,5].includes(number) ? 'life' : [4,6].includes(number) ? 'reading' : [7,8,9].includes(number) ? 'health' : [10,11,12].includes(number) ? 'study' : null;
      const replacement=topic==='health' ? (preset ? ['轻松活动','饮食与感受','健康小目标'] : ['喜欢的运动','照顾身体','轻盈的小步'])[index%3] : topic==='study' ? (preset ? ['学习小步','知识整理','复习安排'] : ['主动回忆','练习与表达','复习旧知识'])[index%3] : `补充记录 ${index+1}`;
      const node={id:'memo:'+memo.id,label:topic===originalTopic ? seedLabels[number-1] : replacement,clusterId:topic,tag:memo.tags.find(t=>params.tags?.includes(t)) || memo.tags[0] || '未分类',memoIds:[memo.id]};
      const previous=nodes.filter(n=>n.clusterId===topic).at(-1);if(previous)edges.push({source:previous.id,target:node.id,relation:preset ? '一起记录与实践' : '从记录走向下一步'});nodes.push(node);
    });
    const clusterEdges=clusters.slice(1).map((cluster,index)=>({source:clusters[index].id,target:cluster.id,relation:preset ? '日常生活里的连接' : '小行动相互支持'}));
    if(clusters.length>1)edges.push({source:nodes.find(n=>n.clusterId===clusters[0].id).id,target:nodes.find(n=>n.clusterId===clusters.at(-1).id).id,relation:preset ? '在回顾里发现关联' : '把不同计划串起来'});
    const topics=new Set(clusters.map(c=>c.id)),insights=[preset ? '**记录正在关心的生活。**' : '**让小行动连接起来。**'];
    if(topics.has('health'))insights.push(preset ? '运动、健康与减肥记录可以关注身体的感受：喜欢的活动、规律的一餐和休息，都值得被看见。' : '健康计划适合从轻松的一步开始；把运动、饮食和休息记录在一起，回看自己能坚持的节奏。');
    if(topics.has('study'))insights.push(preset ? '学习可以在复习、表达和练习之间循环，让知识慢慢成为自己的理解。' : '学习记录下一步可以连接主动回忆与练习：解释一个概念，再复习一张旧卡片。');
    if(topics.has('ideas') || topics.has('life') || topics.has('reading'))insights.push(preset ? '灵感、待办和阅读也在同一张手帐里相遇，先记录，再回顾，慢慢找到自己的节奏。' : '把灵感写下来、把待办拆小、把阅读带进行动，每次回看都能找到一个容易开始的地方。');
    const dates=memos.map(m=>localDay(new Date(m.createdAt))).sort(),scope={...params,from:params.from || dates[0] || null,to:params.to || dates.at(-1) || null};
    return {id:preset ? 'demo-graph-preview-v2' : uid(),version:3,nodes,edges,clusters,clusterEdges,summaries:clusters.map(c=>({tag:c.title,summary:c.summary})),insights:insights.join('\n\n'),tags:params.tags?.length ? [...params.tags] : [...new Set(memos.flatMap(m=>m.tags))],from:scope.from,to:scope.to,coverage:coverage(memos,scope),generatedAt:iso()};
  }
  function tagFixture(data,params={},preset=false) {
    const memos=selectFrom(data,params),suggestions=[];
    const refs=tags=>memos.filter(m=>m.tags.some(t=>tags.includes(t))).map(m=>m.id);
    if(['想法','灵感'].every(t=>data.settings.tags.includes(t)) && refs(['想法','灵感']).length)suggestions.push({action:'merge',tags:['想法','灵感'],reason:preset ? '两类记录都在收集创作点子，可以考虑统一入口。' : '创意记录可以先放在一起，再按正在推进的小作品回看。',memoIds:refs(['想法','灵感'])});
    if(data.settings.tags.includes('健康') && refs(['健康']).length)suggestions.push({action:'check',tag:'健康',reason:preset ? '运动、饮食和身体感受可以归在健康主题下，保留运动和减肥作为更具体的入口。' : '健康主题可以关注可持续的小行动；运动和减肥标签便于分别回顾不同的目标。',memoIds:refs(['健康'])});
    if(data.settings.tags.includes('学习') && refs(['学习']).length)suggestions.push({action:'check',tag:'学习',reason:preset ? '英语、复习和知识笔记已有共同主题，可以保留学习标签集中回看。' : '把学习笔记和下一次复习接起来，标签不必太细，能找到材料就很好。',memoIds:refs(['学习'])});
    return {suggestions,coverage:coverage(memos,params),generatedAt:iso()};
  }
  function enrich(data) {
    if(Number(data.contentRevision)>=CONTENT_REVISION)return updateDailyFormat(data);
    const additions=[
      ['下班后去公园散步，选一条喜欢的路线。希望运动先成为让我放松的小习惯。',['运动','健康'],0],
      ['减肥计划先不盯住体重数字：慢慢吃饭、记录饱足感，也看看自己今天有没有精神。',['健康','减肥'],1],
      ['周末整理健康记录，看看散步、休息和规律吃饭哪些最容易坚持。给减肥目标留一点耐心。',['健康','运动','减肥'],0],
      ['每天练一点英语：读一小段文章，用自己的话说出大意，再复习几个旧单词。',['学习'],0],
      ['学习笔记别只抄内容，读完合上书，试着解释一个知识点，记下还没弄懂的问题。',['学习','笔记'],1],
      ['明天安排一小段复习时间，从一道基础题开始，把需要补看的课程资料列出来。',['学习','待办'],0]
    ];
    additions.forEach(([content,tags,ago],index)=>{const id=`demo-memo-${index+7}`;if(data.memos.some(m=>m.id===id))return;const time=sampleTime(ago,index);data.memos.push({id,content,tags,createdAt:time,updatedAt:time});});
    data.settings.tagOrder ||= [...data.settings.tags];data.settings.tagEmojis ||= {};data.settings.tagTapes ||= {};
    for(const [tag,emoji,tape] of [['运动','👟','tape-2'],['健康','🌱','tape-6'],['减肥','🍋','tape-9'],['学习','📚','tape-7']]){
      if(!data.settings.tags.includes(tag))data.settings.tags.push(tag);if(!data.settings.tagOrder.includes(tag))data.settings.tagOrder.push(tag);data.settings.tagEmojis[tag] ??= emoji;data.settings.tagTapes[tag] ??= tape;
    }
    const now=iso();
    for(const [topic,name,description] of [['health','轻盈日常','从运动、饮食和休息里，发现照顾自己的小行动。'],['study','学一点点','复习、表达与练习，让学习每天向前一点点。']]){
      const id=`demo-pool-${topic}`;if(!data.pools.some(p=>p.id===id))data.pools.push({id,name,description,habits:[...themeHabits[topic]],sourceFile:'内置卡池',createdAt:now});
    }
    for(const [id,poolId,ago,completed,index] of [['demo-log-health-v2','demo-pool-health',2,true,0],['demo-log-study-v2','demo-pool-study',1,true,1],['demo-log-health-today-v2','demo-pool-health',0,false,3]]){
      if(data.logs.some(l=>l.id===id))continue;const pool=data.pools.find(p=>p.id===poolId),date=dayAgo(ago);data.logs.push({id,date:localDay(date),habit:pool.habits[index] || pool.habits[0],poolId,poolName:pool.name,completed,drawnAt:date.toISOString(),completedAt:completed ? date.toISOString() : null});
    }
    data.suggestions.weeklyDigests ||= [];data.suggestions.tagSuggestionHistory ||= [];data.suggestions.graphHistory ||= [];
    if(!data.suggestions.dailyDigest)data.suggestions.dailyDigest=digestFixture(data,'daily-digest',{},true);
    if(!data.suggestions.weeklyDigests.length)data.suggestions.weeklyDigests.push(digestFixture(data,'weekly-digest',{},true));
    if(!data.suggestions.weeklyDigest)data.suggestions.weeklyDigest=data.suggestions.weeklyDigests[0];
    if(!data.suggestions.tagSuggestionHistory.length){const entry=tagFixture(data,{},true);data.suggestions.tagSuggestionHistory.push(entry);if(!data.suggestions.tagSuggestions?.length)data.suggestions.tagSuggestions=entry.suggestions;}
    if(!data.suggestions.graphHistory.some(g=>g.id==='demo-graph-preview-v2'))data.suggestions.graphHistory.push(graphFixture(data,{},true));
    data.contentRevision=CONTENT_REVISION;return updateDailyFormat(data);
  }
  function period(action, now = new Date()) {
    const start = new Date(now);start.setHours(0,0,0,0);
    start.setDate(start.getDate()-(action==='weekly-digest' ? (start.getDay()+6)%7 : 1));
    const end = new Date(start);end.setDate(end.getDate()+(action==='weekly-digest' ? 7 : 2));
    const last = new Date(end);last.setDate(last.getDate()-1);
    const thursday = new Date(Date.UTC(start.getFullYear(),start.getMonth(),start.getDate()));
    thursday.setUTCDate(thursday.getUTCDate()+4-(thursday.getUTCDay() || 7));
    const year=thursday.getUTCFullYear(),first=new Date(Date.UTC(year,0,1));
    return {start:start.toISOString(),end:end.toISOString(),asOf:now.toISOString(),asOfLocal:now.toLocaleString('sv-SE'),date:localDay(now),from:localDay(start),to:localDay(last),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,...(action==='weekly-digest' ? {week:`${year}-W${String(Math.ceil(((thursday-first)/86400000+1)/7)).padStart(2,'0')}`} : {})};
  }
  function seed() {
    const now=iso();
    const examples = [
      ['把零散的灵感记下来，慢慢做成一个温馨的手帐工具。',['想法'],0],
      ['想让手帐像纸质笔记本：暖色纸张、花纹胶带，还有一只会陪伴的小猫。',['想法','灵感'],0],
      ['明天下午去取快递，顺便买牛奶和面包。',['待办'],0],
      ['读书时把喜欢的句子记下来，每天抽一张小卡片，把想法变成行动。',['灵感','笔记'],1],
      ['事情太多时，先写下最小的一步，再决定今天从哪里开始。',['问题','待办'],1],
      ['周末留十分钟回顾便签，把记录、阅读和习惯串起来。',['笔记'],0]
    ];
    const data=enrich({version:VERSION,initializedAt:now,settings:{agent:'cc',dailyDigestTime:'23:55',weeklyDigestDay:'sunday',weeklyDigestTime:'23:59',tags:['想法','待办','灵感','笔记','问题'],tagOrder:['想法','待办','灵感','笔记','问题'],tagEmojis:{想法:'🌻',待办:'📋',灵感:'🌿',笔记:'📖',问题:'🔥'},tagTapes:{想法:'tape-3',待办:'tape-4',灵感:'tape-1',笔记:'tape-8',问题:'tape-5'},theme:'gold'},
      memos:examples.map(([content,tags,ago],index)=>{const time=sampleTime(ago,index);return {id:`demo-memo-${index+1}`,content,tags,createdAt:time,updatedAt:time};}),
      suggestions:{dailyDigest:null,weeklyDigest:null,weeklyDigests:[],tagSuggestions:[],tagSuggestionHistory:[],graphHistory:[]},
      pools:[{id:'demo-pool-daily',name:'每天一点点',description:'从一件容易的小事开始，慢慢积累喜欢的生活。',sourceFile:'内置卡池',createdAt:now,habits:[...habits]}],
      logs:[{id:'demo-log-yesterday',date:localDay(dayAgo(1)),habit:habits[3],poolId:'demo-pool-daily',poolName:'每天一点点',completed:true,drawnAt:dayAgo(1).toISOString(),completedAt:dayAgo(1).toISOString()}],scheduled:{tasks:[],pending:[]},backups:[],task:null,job:null,drawIndex:0,tests:{},fired:{}});
    // Put the two new themes within the first visible row for a new demo only.
    // enrich() deliberately retains the existing user's preferred tag order.
    data.settings.tags=['健康','学习','想法','待办','灵感','运动','减肥','笔记','问题'];data.settings.tagOrder=[...data.settings.tags];return data;
  }
  function valid(value) {
    return value?.version===VERSION && Array.isArray(value.memos) && value.memos.every(m=>typeof m.id==='string' && typeof m.content==='string' && Array.isArray(m.tags))
      && Array.isArray(value.settings?.tags) && Array.isArray(value.pools) && value.pools.every(p=>typeof p.id==='string' && Array.isArray(p.habits))
      && Array.isArray(value.logs) && Array.isArray(value.scheduled?.tasks) && value.suggestions && Array.isArray(value.backups);
  }
  function readState() { try {const value=JSON.parse(localStorage.getItem(KEY));if(valid(value))return enrich(value);} catch {}return seed(); }
  let state=readState(),revision=0,streamId=uid(),testBusy=null;
  const instanceId=uid(),journalPage=!/cat-sanctuary\.html$/.test(location.pathname);
  let executing=null;
  const sources=new Set(),requests=[];
  const nativeFetch=window.fetch.bind(window);
  const save = () => {try {localStorage.setItem(KEY,JSON.stringify(state));} catch {/* Private browsing and storage quotas still allow this session. */}};
  function lease() {try {return JSON.parse(localStorage.getItem(RUNNER_KEY));}catch {return null;}}
  function renew(taskId) {
    const current=lease();
    if(current && current.taskId===taskId && current.owner!==instanceId && current.until>Date.now())return false;
    try {localStorage.setItem(RUNNER_KEY,JSON.stringify({owner:instanceId,taskId,until:Date.now()+Math.max(5000,delay*3)}));}catch {}
    return true;
  }
  function release(taskId) {
    const current=lease();
    if(current?.owner===instanceId && (!taskId || current.taskId===taskId))try {localStorage.removeItem(RUNNER_KEY);}catch {}
  }
  async function savedResult(taskId) {
    while(state.task?.id===taskId && state.task.status==='running')await pause(Math.max(50,delay));
    if(state.task?.id===taskId && state.task.status==='completed')return JSON.parse(state.task.messages.at(-1).text);
    throw new Error('演示任务已更新，请查看最新结果');
  }
  const snapshot = () => ({type:'snapshot',streamId,revision,task:state.task ? {...copy(state.task),elapsedMs:Math.max(0,(state.task.finishedAt ?? Date.now())-state.task.startedAt)} : null});
  function publish() {
    revision++;save();
    const data=JSON.stringify(snapshot());
    for(const source of sources)source.dispatchEvent(new MessageEvent('task',{data}));
  }
  function stage(text) {
    if(state.task?.status!=='running')return;
    state.task.stage=text;state.task.updatedAt=Date.now();state.task.stages.push({stage:text,at:Date.now()});publish();
  }
  const busy = () => state.task?.status==='running' || Boolean(testBusy);
  const json = (data,status=200) => new Response(JSON.stringify(copy(data)),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
  const error = (message,status=400,extra={}) => json({error:message,...extra},status);
  const busyError = () => error(`正在处理「${state.task?.name || testBusy?.name || 'AI任务'}」，请稍后再试`,409,{busy:true});
  const status = () => ({agent:state.settings.agent,name:names[state.settings.agent],serviceId:SERVICE,configured:true,busy:busy(),task:state.task?.status==='running' ? state.task.name : testBusy?.name || '',startedAt:state.task?.status==='running' ? state.task.startedAt : testBusy?.startedAt || null,elapsedMs:busy() ? Math.max(0,Date.now()-(state.task?.status==='running' ? state.task.startedAt : testBusy.startedAt)) : 0,maintenance:false});
  const readiness = () => ({serviceId:SERVICE,version:'1.0.0',checking:false,agents:Object.entries(names).map(([id,name])=>({id,name,state:'detected',canTest:true,test:state.tests[id] || null}))});
  function select(params={},range=null) { return selectFrom(state,params,range); }
  function search(memos,keyword='',mode='exact') {
    const norm=t=>String(t).normalize('NFKC').toLowerCase().trim();
    const display=(a,b)=>Number(Boolean(b.pinned))-Number(Boolean(a.pinned)) || new Date(b.createdAt)-new Date(a.createdAt);
    const ordered=[...memos].sort(display),query=norm(keyword);if(!query)return ordered;
    const compact=t=>t.replace(/[\p{P}\p{Z}\s]/gu,'');
    const terms=typeof Intl.Segmenter==='function' ? [...new Intl.Segmenter('zh',{granularity:'word'}).segment(query)].filter(p=>p.isWordLike).map(p=>p.segment) : query.split(/\s+/);
    const score=m=>{const text=norm([m.content,...m.tags].join('\n'));if(text.includes(query))return 100;if(mode!=='fuzzy')return 0;if(compact(query) && compact(text).includes(compact(query)))return 90;return terms.length && terms.every(t=>text.includes(t)) ? 75 : 0;};
    return ordered.map(memo=>({memo,score:score(memo)})).filter(item=>item.score).sort((a,b)=>b.score-a.score).map(item=>item.memo);
  }
  function coverage(memos,params={},range=null) {
    return {matchedCount:memos.length,processedCount:memos.length,batchCount:memos.length ? 1 : 0,complete:true,tags:params.tags || [],from:range?.from || params.from || null,to:range?.to || params.to || null,promptVersion:'demo-v2'};
  }
  function makeDigest(action,params={}) { return digestFixture(state,action,params,false); }
  function makeGraph(params={}) { return graphFixture(state,params,false); }
  function makePool(source,input={}) {
    const topic=inputTopic(input),bank=topic==='daily' ? habits : themeHabits[topic];
    const name=topic==='health' ? '健康小步' : topic==='study' ? '学习微光' : source==='wish' ? '慢慢生长' : '日常微光';
    const description=topic==='health' ? '用轻松的小行动，照顾运动和生活的节奏。' : topic==='study' ? '用复习、表达和练习积累自己的理解。' : '用30个小行动，照顾喜欢的生活。';
    // Rotating a fixed bank makes a generated pool visibly different from its
    // built-in preview while repeated requests still produce identical cards.
    const cards=topic==='daily' ? [...bank] : [...bank.slice(3),...bank.slice(0,3)];
    return {id:uid(),name,description,habits:cards,sourceFile:source==='wish' ? '我的愿望' : input.sourceName || '粘贴文字',sourceType:source==='wish' ? 'wish' : input.sourceType || 'text',sourceTruncated:false,createdAt:iso(),...(source==='wish' ? {generationId:input.requestId,wishContext:{wish:input.wish,purpose:input.purpose,effort:input.effort}} : {})};
  }
  function resultFor(kind,input) {
    const params=input.params || {};
    if(kind==='graph') {const graph=makeGraph(params);state.suggestions.graphHistory.push(graph);state.task.target={type:kind,id:graph.id,generatedAt:graph.generatedAt};return {type:kind,graph};}
    if(kind==='tag-suggestions') {
      const entry=tagFixture(state,params,false);state.suggestions.tagSuggestions=entry.suggestions;state.suggestions.tagSuggestionHistory.unshift(entry);state.task.target={type:kind,generatedAt:entry.generatedAt};return {type:kind,...entry};
    }
    if(['daily-digest','weekly-digest'].includes(kind)) {
      const digest=makeDigest(kind,params);if(kind==='daily-digest')state.suggestions.dailyDigest=digest;else {state.suggestions.weeklyDigests.unshift(digest);state.suggestions.weeklyDigest=digest;}
      state.task.target={type:kind,generatedAt:digest.generatedAt};return {type:kind,digest};
    }
    if(kind==='habit-material' || kind==='wish-generate') {
      const pool=makePool(kind==='wish-generate' ? 'wish' : 'material',input);state.pools.push(pool);state.task.target={...state.task.target,type:'habit-pool',id:pool.id,generatedAt:pool.createdAt};return {pool};
    }
    if(kind==='wish-purpose')return {stage:'purpose',question:'如果这个小计划慢慢实现了，你最希望生活里多出什么？',options:['多一点从容，少一点匆忙','每天都有一点小小的进步','给自己留一些喜欢的时间']};
    if(kind==='wish-effort')return {stage:'effort',question:'让这件事轻松地开始，你愿意每天给自己留多少时间？',options:['两分钟，先轻轻开始','十分钟，做一件具体的小事','半小时，慢慢投入其中']};
    throw new Error('未知模拟任务');
  }
  function stagesFor(kind) {
    if(kind==='tag-suggestions')return ['正在准备标签整理','正在读取便签','正在整理标签建议','正在保存标签建议'];
    if(kind==='graph')return ['正在准备思绪图谱','正在读取便签','正在生成关联图谱','正在保存思绪图谱'];
    if(kind.startsWith('wish-') && kind!=='wish-generate')return ['正在准备引导问题','正在想一想','正在生成引导问题','正在校验回答选项'];
    if(kind==='habit-material' || kind==='wish-generate')return ['正在准备习惯卡池','正在读取参考素材','正在生成30张习惯卡','正在保存习惯卡池'];
    return ['正在准备任务','正在读取便签',kind==='weekly-digest' ? '正在生成本周总结' : '正在生成今日摘要','正在保存整理结果'];
  }
  function begin(kind,input,name,target) {
    const now=Date.now();
    state.task={id:uid(),agent:state.settings.agent,name,stage:'正在准备任务',status:'running',startedAt:now,finishedAt:null,updatedAt:now,error:null,target,messages:[],stages:[{stage:'正在准备任务',at:now}],truncated:false};
    state.job={kind,input:copy(input),taskId:state.task.id};renew(state.task.id);publish();
  }
  async function execute(kind,input,send) {
    const taskId=state.task.id,stages=stagesFor(kind),question=kind==='wish-purpose' ? '如果这个小计划慢慢实现了，你最希望生活里多出什么？' : '让这件事轻松地开始，你愿意每天给自己留多少时间？';
    const handoff=async()=>{const result=await savedResult(taskId);send?.('result',copy(result));return result;};
    executing=taskId;
    try {
    for(let index=0;index<stages.length;index++) {
      if(state.task?.id!==taskId || state.task.status!=='running')throw new Error('任务已更新');
      if(!renew(taskId))return await handoff();
      stage(stages[index]);send?.('status',{text:stages[index]+'…'});
      if(kind==='wish-purpose' || kind==='wish-effort')send?.('question',{text:question.slice(0,Math.ceil(question.length*(index+1)/stages.length))});
      if(index===2){state.task.messages=[{id:'demo-reply',phase:'answer',stage:stages[index],text:'已梳理记录中的主题，正在准备结果。'}];publish();}
      await pause(delay);
    }
    if(!renew(taskId))return await handoff();
    const result=resultFor(kind,input);
    state.task.status='completed';state.task.finishedAt=Date.now();state.task.updatedAt=Date.now();state.task.stage=kind==='wish-purpose' || kind==='wish-effort' ? '引导问题已准备好' : '已完成并保存';state.task.stages.push({stage:state.task.stage,at:Date.now()});
    state.task.messages=[{id:'demo-reply',phase:'answer',stage:state.task.stage,text:JSON.stringify(result)}];state.job=null;publish();
    send?.('result',copy(result));return result;
    } finally {if(executing===taskId)executing=null;release(taskId);}
  }
  function streamWish(kind,input) {
    const encoder=new TextEncoder();let closed=false;
    const stream=new ReadableStream({start(controller){
      const send=(event,data)=>{if(!closed)controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));};
      execute(kind,input,send).catch(reason=>{send('error',{error:reason.message});}).finally(()=>{if(!closed){closed=true;controller.close();}});
    },cancel(){closed=true;}});
    return new Response(stream,{headers:{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store'}});
  }
  async function bodyOf(body) {
    if(body instanceof FormData)return Object.fromEntries(body.entries());
    if(typeof body==='string')return body ? JSON.parse(body) : {};
    return {};
  }
  function exportData() {
    return {'memos.json':{memos:copy(state.memos)},'settings.json':copy(state.settings),'ai_suggestions.json':copy(state.suggestions),'habit_pools.json':{pools:copy(state.pools)},'habit_log.json':{logs:copy(state.logs)},'scheduled_tasks.json':copy(state.scheduled)};
  }
  function backupData() {
    const data=copy(state);data.backups=[];data.task=null;data.job=null;return {application:'memo-journal-offline-demo',version:1,data};
  }
  function addBackup(prefix='manual') {
    const data=backupData(),createdAt=iso(),name=`${prefix}-${createdAt.replace(/[:.]/g,'-')}-${uid().slice(0,8)}.json`;
    const result={name,createdAt,size:new Blob([JSON.stringify(data)]).size,data};state.backups.unshift(result);save();return result;
  }
  function storageStatus() {
    return {version:1,path:'浏览器本地 · Mock Demo（与正式版数据隔离）',source:'offline-demo',initializedAt:state.initializedAt,legacyBackup:null,counts:{memos:state.memos.length,habit_pools:state.pools.length,habit_cards:state.pools.reduce((n,p)=>n+p.habits.length,0),habit_logs:state.logs.length,ai_history:state.suggestions.graphHistory.length+state.suggestions.weeklyDigests.length+state.suggestions.tagSuggestionHistory.length,scheduled_tasks:state.scheduled.tasks.length,pending_notifications:state.scheduled.pending.length},backups:state.backups.map(({data,...info})=>info)};
  }
  async function route(path,method,body,url) {
    const query=Object.fromEntries(url.searchParams),get=method==='GET';
    if(path==='/api/ai/task')return json(snapshot());
    if(path==='/api/ai/status' || path==='/api/cc/status')return json(status());
    if(path==='/api/health')return json({application:'memo-journal',protocol:1,ready:true,instanceId:SERVICE,dataId:SERVICE});
    if(path==='/api/ai/readiness')return json(readiness());
    if(path==='/api/ai/readiness/refresh'){await pause(delay);return json(readiness());}
    if(path==='/api/ai/readiness/test'){
      if(!names[body.agent])return error('请选择受支持的 AI 助手');if(busy())return busyError();
      testBusy={name:`测试 ${names[body.agent]} 连接`,startedAt:Date.now()};state.tests[body.agent]={state:'running'};save();await pause(delay*3);state.tests[body.agent]={state:'success',testedAt:iso()};testBusy=null;save();return json(readiness());
    }
    if(path==='/api/ai/path')return json(status());
    if(path==='/api/settings'){
      if(get)return json(state.settings);
      if(body.agent && !names[body.agent])return error('无效的 AI 助手');
      if(body.agent && body.agent!==state.settings.agent && busy())return busyError();
      for(const key of ['agent','dailyDigestTime','weeklyDigestDay','weeklyDigestTime','tagOrder','tagTapes','tagEmojis','theme','customColors'])if(body[key]!==undefined)state.settings[key]=copy(body[key]);save();return json(state.settings);
    }
    if(path==='/api/memos/random'){
      const pool=select({tags:query.tags ? query.tags.split(',') : []});return json(pool.length ? pool[Math.floor(Math.random()*pool.length)] : null);
    }
    if(path==='/api/memos'){
      if(get){const params={...query,tags:query.tags ? JSON.parse(query.tags) : query.tag ? query.tag.split(',') : []};return json(search(select(params),query.keyword,query.mode));}
      if(typeof body.content!=='string' || !body.content.trim())return error('内容不能为空');
      const memo={id:uid(),content:body.content,tags:Array.isArray(body.tags) ? body.tags : [],createdAt:iso(),updatedAt:iso()};state.memos.push(memo);save();return json(memo);
    }
    if(path.startsWith('/api/memos/')){
      const id=decodeURIComponent(path.slice('/api/memos/'.length)),memo=state.memos.find(m=>m.id===id);
      if(!memo)return error('未找到',404);
      if(method==='DELETE'){state.memos=state.memos.filter(m=>m.id!==id);save();return json({ok:true});}
      if(body.content!==undefined && (typeof body.content!=='string' || !body.content.trim()))return error('内容不能为空');
      for(const key of ['content','tags','pinned'])if(body[key]!==undefined)memo[key]=copy(body[key]);memo.updatedAt=iso();save();return json(memo);
    }
    if(path==='/api/tags'){
      if(get)return json(state.settings.tags);
      const tag=typeof body.tag==='string' ? body.tag.trim() : '';if(!tag)return error('标签不能为空');
      if(!state.settings.tags.includes(tag))state.settings.tags.push(tag);
      if(!state.settings.tagOrder.includes(tag))state.settings.tagOrder.push(tag);
      if(body.emoji)state.settings.tagEmojis[tag]=body.emoji;save();return json(state.settings.tags);
    }
    if(path.startsWith('/api/tags/')){
      const tag=decodeURIComponent(path.slice('/api/tags/'.length));
      if(method==='DELETE'){
        state.settings.tags=state.settings.tags.filter(t=>t!==tag);state.settings.tagOrder=state.settings.tagOrder.filter(t=>t!==tag);delete state.settings.tagEmojis[tag];delete state.settings.tagTapes[tag];state.memos=state.memos.filter(m=>!m.tags.includes(tag));
      }else{
        const name=typeof body.newTag==='string' ? body.newTag.trim() : '';if(!name)return error('empty');if(name!==tag && state.settings.tags.includes(name))return error('exists',409);
        state.settings.tags=state.settings.tags.map(t=>t===tag ? name : t);state.settings.tagOrder=state.settings.tagOrder.map(t=>t===tag ? name : t);
        for(const key of ['tagEmojis','tagTapes']){state.settings[key][name]=state.settings[key][tag];delete state.settings[key][tag];}
        state.memos.forEach(m=>{m.tags=m.tags.map(t=>t===tag ? name : t);});
      }
      save();return json({ok:true,tags:state.settings.tags});
    }
    if(path==='/api/cc/suggestions')return json(state.suggestions);
    if(path==='/api/cc/ask'){
      if(body.action==='search')return json({type:'search',mode:body.params?.mode || 'exact',keywords:[],results:search(select(body.params),body.params?.query,body.params?.mode).map(m=>m.id)});
      const name={'daily-digest':'今日摘要','weekly-digest':'本周总结','graph':'生成思绪图谱','tag-suggestions':'整理标签'}[body.action];
      if(!name)return error('未知操作');if(busy())return busyError();
      if(body.params?.from && body.params?.to && body.params.from>body.params.to)return error('开始日期不能晚于结束日期');
      if(body.action==='graph' && !select(body.params).length)return error('选定范围没有便签，请调整标签或日期');
      begin(body.action,body,name,{type:body.action});return json(await execute(body.action,body));
    }
    if(/^\/api\/cc\/(graph|tag-suggestion|tag-summary|weekly-digest)\//.test(path) && method==='DELETE'){
      const [,kind,id]=path.match(/^\/api\/cc\/([^/]+)\/(.+)$/);
      if(kind==='graph')state.suggestions.graphHistory=state.suggestions.graphHistory.filter(g=>g.id!==decodeURIComponent(id));
      else {const key={'tag-suggestion':'tagSuggestionHistory','tag-summary':'tagSummaries','weekly-digest':'weeklyDigests'}[kind];state.suggestions[key]?.splice(Number(id),1);}
      save();return json({ok:true});
    }
    if(path==='/api/habit/pools')return json({pools:state.pools});
    if(path==='/api/habit/wish'){
      if(!['purpose','effort','generate'].includes(body.stage))return error('未知阶段');
      if(body.stage==='generate'){const previous=state.pools.find(p=>p.generationId===body.requestId);if(previous)return json({pool:previous});}
      if(busy())return busyError();
      const kind='wish-'+body.stage,name=body.stage==='generate' ? '生成愿望卡池' : body.stage==='purpose' ? '明确愿望的目的' : '选择习惯的投入方式';
      begin(kind,body,name,{type:body.stage==='generate' ? 'habit-pool' : 'habit-wish',source:'wish',step:body.stage});return streamWish(kind,body);
    }
    if(path==='/api/habit/pools/generate'){
      if(busy())return busyError();
      const file=body.materialFile || body.zipFile;
      if(!file && (!body.text || !String(body.text).trim()))return error('请先粘贴文字或选择一份素材');
      if(file && file.size>20*1024*1024)return error('素材文件不能超过20 MB',413);
      const text=file && /\.txt$/i.test(file.name) ? await file.slice(0,800000).text() : file ? '' : String(body.text);
      const input={sourceName:file?.name || body.sourceName || '粘贴文字',sourceType:file ? 'file' : 'text',text:text.slice(0,200000)};
      begin('habit-material',input,'生成习惯卡池',{type:'habit-pool',source:'material'});return json(await execute('habit-material',input));
    }
    if(path.startsWith('/api/habit/pools/')){
      const id=decodeURIComponent(path.slice('/api/habit/pools/'.length)),pool=state.pools.find(p=>p.id===id);if(!pool)return error('卡池不存在',404);
      if(method==='DELETE'){state.pools=state.pools.filter(p=>p.id!==id);save();return json({ok:true});}
      for(const key of ['name','description','habits'])if(body[key]!==undefined)pool[key]=copy(body[key]);save();return json({pool});
    }
    if(path==='/api/habit/draw'){
      if(!body.poolId)return error('请选择卡池');const pool=state.pools.find(p=>p.id===body.poolId);if(!pool)return error('卡池不存在',404);if(!pool.habits.length)return error('卡池为空');
      const log={id:uid(),date:localDay(),habit:pool.habits[Math.floor(Math.random()*pool.habits.length)],poolId:pool.id,poolName:pool.name,completed:false,drawnAt:iso(),completedAt:null};state.logs.push(log);save();return json({log});
    }
    if(path==='/api/habit/today')return json({logs:state.logs.filter(l=>l.date===localDay())});
    if(path==='/api/habit/log')return json({logs:state.logs.filter(l=>query.date ? l.date===query.date : query.month ? l.date.startsWith(query.month) : true).sort((a,b)=>b.date.localeCompare(a.date))});
    if(path.startsWith('/api/habit/log/')){
      const id=decodeURIComponent(path.split('/')[4]),entry=state.logs.find(l=>l.id===id);if(!entry)return error('记录不存在',404);
      if(method==='DELETE'){state.logs=state.logs.filter(l=>l.id!==id);save();return json({ok:true});}
      entry.completed=true;entry.completedAt=iso();save();return json(entry);
    }
    if(path==='/api/habit/calendar'){
      const calendar={},prefix=`${query.year}-${String(query.month).padStart(2,'0')}`;
      state.logs.filter(l=>l.date.startsWith(prefix)).forEach(l=>{if(l.completed)calendar[l.date]='completed';else if(!calendar[l.date])calendar[l.date]=l.date<localDay() ? 'missed' : 'drawn';});return json({calendar});
    }
    if(path==='/api/scheduled/pending'){tickReminders();const pending=state.scheduled.pending.splice(0);save();return json({pending});}
    if(path==='/api/scheduled/test'){state.scheduled.pending.push({id:uid(),message:'记忆手帐： 这是一条测试通知',firedAt:iso()});save();return json({ok:true});}
    if(path==='/api/scheduled'){
      if(get)return json(state.scheduled);if(typeof body.content!=='string' || !body.content.trim() || !body.time)return error('时间和内容不能为空');if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.time))return error('时间格式需要 HH:mm');
      const entry={id:uid(),date:body.date || null,time:body.time,content:body.content,createdAt:iso()};state.scheduled.tasks.push(entry);save();return json(entry);
    }
    if(path.startsWith('/api/scheduled/')){state.scheduled.tasks=state.scheduled.tasks.filter(t=>t.id!==decodeURIComponent(path.slice('/api/scheduled/'.length)));save();return json({ok:true});}
    if(path==='/api/storage/status')return json(storageStatus());
    if(path==='/api/storage/backup')return json(addBackup());
    if(path==='/api/storage/export')return new Response(zip(exportData()),{headers:{'Content-Type':'application/zip'}});
    if(path.startsWith('/api/storage/backups/')){const found=state.backups.find(b=>b.name===decodeURIComponent(path.slice('/api/storage/backups/'.length)));return found ? json(found.data) : error('备份不存在',404);}
    if(path==='/api/storage/restore'){
      if(busy())return busyError();let incoming;
      if(body.backup && body.name)return error('请选择一种恢复方式');
      if(body.backup){try {incoming=JSON.parse(await body.backup.text());}catch {return error('请使用本演示版导出的 JSON 备份；正式版数据库不会在演示页中读取');}}
      else incoming=state.backups.find(b=>b.name===body.name)?.data;
      if(incoming?.application!=='memo-journal-offline-demo' || !valid(incoming.data))return error('备份不存在或格式不正确，请使用本演示版导出的备份');
      addBackup('before-restore');const backups=state.backups;state=enrich(copy(incoming.data));state.backups=backups;state.task=null;state.job=null;publish();return json({ok:true});
    }
    // Unknown API routes are deliberately closed, including on localhost where
    // a real Memo Journal server might be running alongside this static demo.
    return error('演示版没有这个接口',404);
  }
  window.fetch=async function(input,options={}) {
    const url=new URL(typeof input==='string' || input instanceof URL ? input : input.url,location.href);
    if(url.pathname!=='/api' && !url.pathname.startsWith('/api/'))return nativeFetch(input,options);
    const method=String(options.method || input?.method || 'GET').toUpperCase();
    requests.push({path:url.pathname,method});if(requests.length>1000)requests.shift();
    if(options.signal?.aborted)throw options.signal.reason || new DOMException('Aborted','AbortError');
    try {const rawBody=options.body ?? (typeof Request!=='undefined' && input instanceof Request && method!=='GET' && method!=='HEAD' ? await input.clone().text() : undefined);const body=await bodyOf(rawBody);return await route(url.pathname,method,body,url);}
    catch(reason){return error(reason.message || '模拟请求失败');}
  };
  class DemoEventSource extends EventTarget {
    constructor(url) {
      super();this.url=new URL(url,location.href).href;this.readyState=0;this.withCredentials=false;this.onopen=null;this.onerror=null;this.onmessage=null;
      if(new URL(this.url).pathname!=='/api' && !new URL(this.url).pathname.startsWith('/api/'))throw new Error('演示页不连接外部事件流');
      sources.add(this);setTimeout(()=>{if(this.readyState===2)return;this.readyState=1;this.onopen?.(new Event('open'));this.dispatchEvent(new Event('open'));this.dispatchEvent(new MessageEvent('task',{data:JSON.stringify(snapshot())}));},0);
    }
    close(){this.readyState=2;sources.delete(this);}
  }
  Object.assign(DemoEventSource,{CONNECTING:0,OPEN:1,CLOSED:2});Object.assign(DemoEventSource.prototype,{CONNECTING:0,OPEN:1,CLOSED:2});window.EventSource=DemoEventSource;
  // A store-only ZIP avoids needing a server, third-party archive service, or
  // fetching a dependency. CRC-32 and central-directory records follow ZIP32.
  function zip(files) {
    const encoder=new TextEncoder(),chunks=[],directory=[];let offset=0;
    const crc=bytes=>{let c=0xffffffff;for(const byte of bytes){c^=byte;for(let b=0;b<8;b++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;};
    for(const [name,data] of Object.entries({...files,'export-info.json':{application:'memo-journal',version:1,exportedAt:iso(),source:'offline-demo'}})){
      const filename=encoder.encode(name),bytes=encoder.encode(JSON.stringify(data,null,2)),checksum=crc(bytes),header=new Uint8Array(30+filename.length),view=new DataView(header.buffer);
      view.setUint32(0,0x04034b50,true);view.setUint16(4,20,true);view.setUint32(14,checksum,true);view.setUint32(18,bytes.length,true);view.setUint32(22,bytes.length,true);view.setUint16(26,filename.length,true);header.set(filename,30);
      const central=new Uint8Array(46+filename.length),cv=new DataView(central.buffer);cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint32(16,checksum,true);cv.setUint32(20,bytes.length,true);cv.setUint32(24,bytes.length,true);cv.setUint16(28,filename.length,true);cv.setUint32(42,offset,true);central.set(filename,46);directory.push(central);chunks.push(header,bytes);offset+=header.length+bytes.length;
    }
    const size=directory.reduce((n,item)=>n+item.length,0),end=new Uint8Array(22),view=new DataView(end.buffer);view.setUint32(0,0x06054b50,true);view.setUint16(8,directory.length,true);view.setUint16(10,directory.length,true);view.setUint32(12,size,true);view.setUint32(16,offset,true);return new Blob([...chunks,...directory,end],{type:'application/zip'});
  }
  document.addEventListener('click',async event=>{
    const link=event.target.closest?.('a[href]');if(!link)return;
    const url=new URL(link.href,location.href);if(url.pathname!=='/api' && !url.pathname.startsWith('/api/'))return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!url.pathname.startsWith('/api/storage/'))return;
    const response=await window.fetch(url.href);if(!response.ok)return;
    const blob=await response.blob(),download=document.createElement('a'),objectURL=URL.createObjectURL(blob);
    download.href=objectURL;download.download=url.pathname.endsWith('/export') ? `memo-json-${localDay()}.zip` : decodeURIComponent(url.pathname.split('/').at(-1));document.body.append(download);download.click();download.remove();setTimeout(()=>URL.revokeObjectURL(objectURL),1000);
  },true);
  function tickReminders() {
    const now=new Date(),date=localDay(now),time=`${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    for(const reminder of state.scheduled.tasks){const key=`${reminder.id}:${date}`;if((!reminder.date || reminder.date===date) && reminder.time===time && !state.fired[key]){state.fired[key]=true;state.scheduled.pending.push({id:uid(),message:'记忆手帐： '+reminder.content,firedAt:iso()});save();}}
    if(!document.getElementById('app') || busy())return;
    const weekDays=['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
    for(const kind of ['daily-digest','weekly-digest']){
      const key=`${kind}:${date}`,due=kind==='daily-digest' ? time===state.settings.dailyDigestTime : time===state.settings.weeklyDigestTime && weekDays[now.getDay()]===state.settings.weeklyDigestDay;
      if(due && !state.fired[key]){state.fired[key]=true;begin(kind,{},kind==='daily-digest' ? '今日摘要' : '本周总结',{type:kind});void execute(kind,{});break;}
    }
  }
  window.addEventListener('storage',event=>{
    if(event.key!==KEY || !event.newValue)return;
    try {const incoming=JSON.parse(event.newValue);if(valid(incoming)){state=incoming;revision++;const data=JSON.stringify(snapshot());for(const source of sources)source.dispatchEvent(new MessageEvent('task',{data}));}} catch {}
  });
  window.__MEMO_DEMO__=Object.freeze({delay,requests,snapshot:()=>copy(state),get task(){return copy(state.task);},reset(){state=seed();streamId=uid();revision=0;save();publish();},storageKey:KEY});
  function resumeTask() {
    if(!journalPage || executing || state.task?.status!=='running' || !state.job)return;
    if(renew(state.task.id))void execute(state.job.kind,state.job.input).catch(()=>{});
  }
  window.addEventListener('pagehide',()=>release());
  save();setInterval(tickReminders,10000);setInterval(resumeTask,1000);
  // Only one journal page owns a running script. Opening the cat room merely
  // observes shared settings; refreshing the journal can resume an abandoned job.
  resumeTask();
})();
