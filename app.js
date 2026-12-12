const $=id=>document.getElementById(id)
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const chars=s=>s.replace(/[^\p{L}\p{N}]/gu,'').length
const contests={
 '软件创新大赛':['技术创新','系统可靠性','应用价值'],
 '中国国际大学生创新大赛':['市场需求','商业模式','团队执行'],
 '挑战杯':['研究创新','实证方法','社会价值'],
 '大学生创新创业训练计划':['研究目标','可行性','阶段成果'],
 '课程汇报':['知识应用','实现过程','实验结果']
}
let ai=false,material,contest,focus,items,judge,limit,rounds,log,begin,tick,rec,stream,ctx,frame,quiet=0,last=0,pauses=0,voiced=0,heard=0
const warn=s=>$('notice').textContent=s
function page(n){
 document.querySelectorAll('section').forEach((s,i)=>s.hidden=i!==n)
 document.querySelector('nav').innerHTML=['项目准备','专属题库','模拟答辩','评估报告'].map((s,i)=>`<span class="${i<=n?'active':''}"><b>${i<n?'✓':i+1}</b>${s}</span>`).join('<hr>')
 scrollTo(0,0)
}
page(0)
for(let i=0;i<67;i++){
 let h=4+Math.abs(Math.cos(i*.23)*Math.sin(i*.55))*34
 $('wave').innerHTML+=`<path d="M${5*i} ${85-h}v${2*h}"/>`
}
$('contest').innerHTML=Object.keys(contests).map(s=>`<option>${s}</option>`).join('')
$('contest').onchange=()=>$('focus').innerHTML=contests[$('contest').value].map(s=>`<p>${s}</p>`).join('')
$('contest').onchange()
fetch('/config').then(r=>r.json()).then(v=>{ai=v;if(v)$('mode').textContent='● 模型模式 · 材料与实录将发送至配置的服务'})
const update=()=>$('count').textContent=chars($('source').value)+' 字'
$('source').oninput=update
$('demo').onclick=()=>{
 $('source').value='知课是一款面向高校学生的课程答疑助手。学生在复习时难以快速定位分散在课件中的知识点。我们采用 RAG 检索增强生成，结合向量检索与原文引用，为回答提供可核对的页码。团队邀请了 30 名学生试用，与关键词搜索相比，平均检索时间缩短了 35%。下一步计划接入更多课程，并完善数据权限管理。'
 $('filename').textContent='知课 · 虚构演示项目'
 update();warn('')
}
$('drop').ondragover=e=>e.preventDefault()
$('drop').ondrop=e=>{e.preventDefault();upload(e.dataTransfer.files[0])}
$('file').onchange=e=>upload(e.target.files[0])
async function upload(f){
 if(!f)return
 $('file').value=''
 if(f.size>15000000)return warn('文件超过 15 MB')
 warn('正在提取正文…');$('build').disabled=true
 try{
 const r=await fetch('/extract',{method:'POST',body:f,headers:{'X-Ext':f.name.split('.').pop().toLowerCase()}})
 if(!r.ok)throw Error()
 $('source').value=await r.json();$('filename').textContent=f.name;update();warn('')
 }catch{warn('无法读取该文件。请使用未加密的文本型 PDF、DOCX、PPTX 或粘贴正文。')}
 finally{$('build').disabled=false}
}
async function infer(task,extra,valid){
 if(!ai)return
 warn('评委正在分析…')
 try{
 const r=await fetch('/'+task,{method:'POST',body:JSON.stringify({contest,focus,material:material.slice(0,16000),...extra})})
 const data=await r.json()
 if(!valid(data))throw Error()
 warn('');return data
 }catch{warn('模型请求失败，本次使用本地规则。')}
}
const topics=[
 [/RAG|检索增强/i,'RAG','如果检索到了错误资料，如何避免模型编造答案？','给出拒答条件、引用核查和错误率对比。'],
 [/人工智能|大模型|AI|深度学习/i,'模型','为什么必须使用这个模型？与简单基线相比提升多少？','比较精度、推理成本与延迟。'],
 [/硬件|传感器|单片机/,'硬件','传感器失效时系统如何处理？','给出故障场景、降级策略和实测数据。'],
 [/数据|隐私/,'数据','数据从哪里来，如何确认质量与授权范围？','说明来源、清洗、权限和验证方法。'],
 [/用户|市场|客户/,'用户','如何证明用户愿意持续使用？','区分访谈意愿和真实留存。']
]
const prompts=[
 ['相对现有方案，最关键的改进是什么？','去掉这项改进，结果会差多少？','选同一任务和基线，对照说明差异。'],
 ['最容易失败的环节是什么？','如何设计一次可重复的测试来验证？','描述边界、实验条件、结果与补救方案。'],
 ['怎样证明项目已经产生实际成效？','换一批对象，结果还成立吗？','交代样本、指标和适用范围。']
]
function localBank(){
 const title=material.split(/[。\n！]/)[0].slice(0,22)
 const rows=focus.map((tag,i)=>({tag,q:`从${tag}看，「${title}」${prompts[i][0]}`,follow:prompts[i][1],hint:prompts[i][2]}))
 const t=topics.find(x=>x[0].test(material))
 rows.splice(1,0,t?{tag:t[1],q:t[2],follow:'这个方案在哪些条件下仍会失效？',hint:t[3]}:{tag:'可行性',q:'最依赖哪项外部资源？',follow:'资源受限时会保留什么？',hint:'列出关键依赖和替代方案。'})
 const evidence= /\d+[%％人名次秒组个]/.test(material)
 rows.push({tag:'证据',q:evidence?'材料中的数字是怎么测出来的？':'材料中未找到明确的量化证据，准备怎样验证效果？',follow:'如何排除其他因素的影响？',hint:'提供原始记录、对照组和统计口径。'})
 return rows
}
$('build').onclick=async()=>{
 material=$('source').value.trim()
 if(chars(material)<10)return warn('请先填入至少 10 字的项目介绍。')
 contest=$('contest').value;focus=contests[contest];warn('')
 $('build').disabled=true
 const data=await infer('bank',{},d=>Array.isArray(d.items)&&d.items.length>=3&&d.items.every(x=>['q','tag','hint','follow'].every(k=>typeof x[k]==='string'&&x[k].trim())))
 $('build').disabled=false
 items=data?.items.slice(0,5)||localBank()
 $('bank').innerHTML=`<h1>专属问答库</h1><p>${contest} · ${data?'模型生成 · 最多读取前 16000 字符':'本地规则生成'} · ${items.length} 道题</p>
 <article><div class="row"><label>评委风格<select id="judge"><option>技术架构师</option><option>投资人</option><option>严厉评委</option></select></label><label>陈述时长（分钟）<select id="limit"><option>3</option><option>1</option><option>5</option><option>8</option></select></label><label>问答轮数<select id="rounds"><option>3</option><option>5</option></select></label><label><input id="speak" type="checkbox" checked>朗读提问</label><button id="start">进入模拟答辩 →</button></div>
 <div class="row"><button class="alt" id="back">修改材料</button><button class="link" id="save">导出分工手册 ↓</button></div></article>
 ${items.map((x,i)=>`<article><div class="row"><em>0${i+1} · ${esc(x.tag)}</em><input id="owner${i}" placeholder="填写负责人"></div><h3>${esc(x.q)}</h3><details><summary>深度追问与回答思路</summary><p>追问　${esc(x.follow)}</p><p>思路　${esc(x.hint)}</p></details></article>`).join('')}`
 $('back').onclick=()=>{warn('');page(0)}
 $('start').onclick=start
 $('save').onclick=()=>download('分工手册',items.map((x,i)=>[x.tag,$('owner'+i).value||'待分配',x.q,x.follow,x.hint].join('\n')).join('\n\n'))
 page(1)
}
function download(name,s){
 const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([s],{type:'text/plain;charset=utf-8'}));a.download=name+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)
}
function start(){
 judge=$('judge').value;rounds=+$('rounds').value;limit=60*$('limit').value
 log=[];pauses=voiced=heard=0;warn('');page(2);turn('请介绍你的项目、解决方案和验证结果。')
}
function stopMic(){
 const r=rec;rec=null
 if(r)r.abort()
 stream?.getTracks().forEach(t=>t.stop());stream=null
 cancelAnimationFrame(frame);ctx?.close();ctx=null
 if($('mic'))$('mic').textContent='开启语音输入'
}
async function listen(){
 if(rec)return stopMic()
 window.speechSynthesis?.cancel()
 const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition
 if(!Recognition||!navigator.mediaDevices)return warn('浏览器不支持语音识别，请使用文本输入。')
 const box=$('answer'),button=$('mic')
 button.disabled=true
 let r
 try{
 const audio=await navigator.mediaDevices.getUserMedia({audio:true})
 if(box!==$('answer')||box.disabled||$('room').hidden){audio.getTracks().forEach(t=>t.stop());return}
 stream=audio;ctx=new AudioContext()
 const meter=ctx.createAnalyser(),buf=new Float32Array(meter.fftSize)
 ctx.createMediaStreamSource(stream).connect(meter)
 quiet=0;last=performance.now()
 function sample(now){
 const dt=Math.min(150,now-last);last=now
 meter.getFloatTimeDomainData(buf)
 if(Math.sqrt(buf.reduce((a,x)=>a+x*x,0)/buf.length)<.025)quiet+=dt
 else{if(quiet>=1200)pauses++;quiet=0;voiced+=dt}
 frame=requestAnimationFrame(sample)
 }
 frame=requestAnimationFrame(sample)
 rec=r=new Recognition();r.lang='zh-CN';r.continuous=true;r.interimResults=true
 r.onresult=e=>{
 if(rec!==r)return
 let tmp=''
 for(let i=e.resultIndex;i<e.results.length;i++){
 const s=e.results[i][0].transcript
 if(e.results[i].isFinal){box.value+=s;heard+=chars(s)}else tmp+=s
 }
 $('interim').textContent=tmp
 }
 r.onerror=e=>{if(rec===r)warn('语音识别中断（'+e.error+'），可重试或键入。')}
 r.onend=()=>{if(rec===r)stopMic()}
 r.start();button.textContent='停止收音';warn('')
 }catch{stopMic();warn('麦克风或语音服务不可用，请检查权限或键入。')}
 finally{button.disabled=false}
}

function followup(a){
 const t=topics.find(x=>x[0].test(a)&&!log.some(l=>l.q.includes(x[2])))
 const style={'技术架构师':'请从技术实现角度说明','投资人':'请结合成本和用户收益回答','严厉评委':'请直接拿出可核验的证据'}[judge]
 const quote=a.split(/[。！\n]/).filter(Boolean).sort((a,b)=>b.length-a.length)[0]?.slice(0,26)
 const next=items.flatMap(x=>[x.q,x.follow]).find(q=>!log.some(l=>l.q.includes(q)))||items[0].follow
 return `${style}。你提到「${quote||a.slice(0,20)}」，${t?t[2]:/\d/.test(a)&&!log.some(l=>l.q.includes('统计口径'))?'这个数字的统计口径和对照组是什么？':next}`
}
function turn(q){
 const i=log.length
 $('room').innerHTML=`<div class="row"><h1>${i?'评委问答 '+i+' / '+rounds:'限时陈述'}</h1><span id="timer"></span></div>
 <article><div class="row"><em>${judge}</em><button class="link" id="read">朗读问题</button></div><h2>${esc(q)}</h2>
 <textarea id="answer" placeholder="键入内容，或开启语音后说话。确认转写完成再提交。"></textarea><p id="interim"></p>
 <small>语音识别可能使用浏览器的在线服务。音量在本地分析，不保存录音。</small>
 <div class="row"><button class="alt" id="mic">开启语音输入</button><button class="link" id="end">${i?'提前结束':'退出训练'}</button><button id="submit">${i===rounds?'查看报告':i?'提交回答':'结束陈述，开始问答'}</button></div></article>
 ${log.map(l=>`<details><summary>${esc(l.q)}</summary><p>${esc(l.a)}</p></details>`).join('')}`
 function read(){
 stopMic()
 if(!window.speechSynthesis)return warn('浏览器不支持朗读。')
 speechSynthesis.cancel()
 const u=new SpeechSynthesisUtterance(q);u.lang='zh-CN';speechSynthesis.speak(u)
 }
 $('read').onclick=read;$('mic').onclick=listen
 if(i&&$('speak').checked)read()
 let cutoff=null
 begin=performance.now()
 const refresh=()=>{
 if(!i&&cutoff===null&&performance.now()-begin>=limit*1000)cutoff=$('answer').value
 const sec=Math.floor((performance.now()-begin)/1000)
 $('timer').textContent=i?sec+' 秒':sec>=limit?'已超时 '+(sec-limit)+' 秒':Math.floor((limit-sec)/60)+':'+String((limit-sec)%60).padStart(2,'0')
 $('timer').style.color=!i&&sec>=limit?'#b44014':''
 }
 refresh();tick=setInterval(refresh,250)
 async function submit(end){
 const a=$('answer').value.trim()
 if(!a&&!end)return warn('请先输入或转写内容。')
 clearInterval(tick);stopMic();window.speechSynthesis?.cancel();warn('')
 $('room').querySelectorAll('button,textarea').forEach(x=>x.disabled=true)
 if(!i&&end)return page(1)
 if(a)log.push({q,a,late:cutoff!==null&&$('answer').value.startsWith(cutoff)?$('answer').value.slice(cutoff.length).trim():'',sec:(performance.now()-begin)/1000})
 if(end||i===rounds)return review()
 const data=await infer('ask',{judge,log,topic:items[i%items.length]},d=>typeof d.q==='string'&&d.q.trim())
 turn(data?.q||(i?followup(a):judge==='投资人'?'谁会为这个项目付费？你验证过支付意愿吗？ '+items.at(-1).q:judge==='严厉评委'?items.at(-1).q:items[0].q))
 }
 $('submit').onclick=()=>submit(false);$('end').onclick=()=>submit(true)
}
window.addEventListener('pagehide',()=>{stopMic();window.speechSynthesis?.cancel()})
function radar(scores){
 const c=$('chart').getContext('2d');c.scale(2,2);c.translate(180,145)
 const names=Object.keys(scores),n=names.length
 function point(i,r){return [Math.sin(i*2*Math.PI/n)*r,-Math.cos(i*2*Math.PI/n)*r]}
 for(let k=5;k>=0;k--){
 c.beginPath()
 names.forEach((s,i)=>c.lineTo(...point(i,k?k*18:scores[s]*.9)))
 c.closePath();c.strokeStyle=k?'#ccdfda':'#077458';c.stroke()
 if(!k){c.fillStyle='#27af883d';c.fill()}
 }
 c.fillStyle='#174c40';c.font='14px Microsoft YaHei';c.textAlign='center'
 names.forEach((s,i)=>c.fillText(s+' '+scores[s],...point(i,122).map((v,j)=>j?v+5:v)))
}
async function review(){
 const d=await infer('review',{log,judge},x=>['content','logic'].every(k=>Number.isInteger(x[k])&&x[k]>=0&&x[k]<=100)&&typeof x.script==='string'&&typeof x.advice==='string')
 const talk=log[0].a,all=log.map(x=>x.a).join('。'),sec=Math.round(log[0].sec)
 const sentences=material.split(/[。！？；\n]+/).map(s=>s.trim()).filter(s=>chars(s)>=4)
 const target=talk.toLowerCase().replace(/\s/g,'')
 const pairs=new Set(Array.from(target,(_,i)=>target.slice(i,i+2)))
 const overlap=s=>{
 const clean=s.toLowerCase().replace(/\s/g,'')
 let hits=0
 for(let i=0;i<clean.length-1;i++)if(pairs.has(clean.slice(i,i+2)))hits++
 return hits/Math.max(1,clean.length-1)
 }
 const missing=sentences.filter(s=>overlap(s)<.25)
 const omitted=new Set(missing)
 const fillers=all.match(/嗯+|啊+|呃+|那个|就是说/g)||[]
 const links=[/问题|痛点|需求|难以|目标/,/通过|方案|采用|实现|方法/,/结果|提升|降低|缩短|验证|%|％/,/因为|所以|因此|首先|最后|但是|相比/]
 const rate=voiced>1000&&heard?Math.round(heard*60000/voiced):null
 const scores={'完整度':d?.content??Math.round(100*(sentences.length-missing.length)/Math.max(1,sentences.length)),'逻辑':d?.logic??links.filter(r=>r.test(all)).length*25,'时间':Math.max(0,Math.round(100-100*Math.max(0,.65-sec/limit,sec/limit-1))),'流畅度':Math.max(0,100-Math.round(500*fillers.length/Math.max(chars(all),1))-pauses*3)}
 if(rate)scores['语速']=Math.max(0,100-Math.round(Math.max(0,160-rate,rate-300)/3))
 const script=d?.script||sentences.filter((s,i)=>!i||links.some(r=>r.test(s))).slice(0,5).map(s=>s.slice(0,95)+(s.length>95?'…':'')).join('。')||material.slice(0,200)
 const advice=d?.advice||[missing.length?'补充下方标记的原稿要点。':'保留现有核心信息。',!links[2].test(all)?'给出验证方法和结果。':'解释实验的对照条件。',sec>limit?'把次要实现细节留到问答。':sec<limit*.65?'用剩余时间举一个实际使用案例。':'保持当前陈述长度。',fillers.length?'用短暂停顿替代填充词。':''].join('')
 $('report').innerHTML=`<h1>答辩评估报告</h1><p>${judge} · 已答 ${log.length-1} 题 · ${d?'模型评估内容与逻辑':'本地规则估算'}，仅供练习</p>
 <div class="grid"><article><h3>训练诊断</h3><p>陈述 ${sec} / ${limit} 秒　<mark>${sec>limit?'超时 '+(sec-limit)+' 秒':'未超时'}</mark></p>
 ${log[0].late?`<p>超时后新增文本（按输入时间估算）<mark>${esc(log[0].late)}</mark></p>`:""}<p>填充词 ${fillers.length} 次　${esc(fillers.slice(0,10).join('、'))}</p><p>${rate?'有效发声约 '+rate+' 字/分钟 · 静音后恢复 '+pauses+' 次':'语音样本不足，未评估语速与停顿'}</p>
 <h3>改进建议</h3><p>${esc(advice)}</p>
 <h3>原稿对照 · 疑似遗漏 ${missing.length} 处</h3><p>${sentences.map(s=>omitted.has(s)?'<mark>'+esc(s)+'</mark>':esc(s)).join('。')}</p>
 <h3>精简稿 · ${d?'模型改写':'原文摘选'}</h3><p>${esc(script)}</p></article>
 <article><b>各维度得分 / 100</b><canvas id="chart" width="720" height="580"></canvas><small>${d?'模型判断内容与逻辑。':'完整度按原稿句子与陈述的连续双字匹配估算，逻辑按问题、方案、结果、连接词计分。'}时间按陈述用时占比，流畅度按填充词密度与停顿扣分。语速按识别字数与有效发声时间估算。</small></article></div>
 <article><h3>答辩实录</h3>${log.map(l=>`<b>${esc(l.q)} · ${Math.round(l.sec)} 秒</b><p>${esc(l.a)}</p>`).join('')}</article>
 <div class="row"><button id="again">返回题库再练</button><button class="alt" id="export">下载报告</button></div><br>`
 page(3);radar(scores)
 $('again').onclick=()=>{warn('');page(1)}
 $('export').onclick=()=>download('答辩评估',Object.entries(scores).map(x=>x.join(' ')).join('\n')+'\n'+$('report').innerText)
}

