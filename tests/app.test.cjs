const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
function app(saved = null, browser = false, initialRoute = null) {
  const elements = new Map();
  const storage = new Map(saved ? [['kh_state_v1', JSON.stringify(saved)]] : []);
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  const ctx = vm.createContext({
    Date: Clock, console,
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, {innerHTML:'', textContent:'', style:{}, classList:{add(){},remove(){},toggle(){}}, scrollIntoView(){},remove(){}});
        return elements.get(id);
      },
      addEventListener(){},
    },
    localStorage: {getItem:k=>storage.get(k)||null, setItem:(k,v)=>storage.set(k,v)},
    setTimeout:()=>1, clearTimeout(){}, setInterval:()=>1, clearInterval(){},
    window:{scrollTo(){}},
  });
  const listeners=new Map();
  const entries=initialRoute?[JSON.parse(JSON.stringify(initialRoute))]:[];
  let position=entries.length-1;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const history={
    get state(){return position>=0?clone(entries[position]):null;},
    replaceState(state){if(position<0){entries.push(clone(state));position=0;}else entries[position]=clone(state);},
    pushState(state){entries.splice(position+1);entries.push(clone(state));position=entries.length-1;},
    back(){if(position>0){position--;listeners.get('popstate')?.({state:history.state});}},
    forward(){if(position<entries.length-1){position++;listeners.get('popstate')?.({state:history.state});}},
  };
  if(browser){ctx.window.history=history;ctx.window.addEventListener=(name,fn)=>listeners.set(name,fn);}
  let reader;
  ctx.FileReader=class {constructor(){reader=this;}readAsText(){}};
  vm.runInContext(script, ctx);
  return {run:s=>vm.runInContext(s,ctx), storage,history, advance:ms=>{now+=ms;}, import(value){
    ctx.upload={files:[{}],value:'backup.json'};
    vm.runInContext('importData(upload)',ctx);
    reader.result=JSON.stringify(value);reader.onload();
  }};
}

test('all 1,000 questions, points, answers, and case-sensitive image paths are valid', () => {
  const a = app();
  const data = a.run('DATA');
  assert.equal(data.length, 1000);
  assert.equal(new Set(data.map(q=>q.id)).size, 1000);
  const files = new Set(fs.readdirSync(path.join(root,'images')));
  for (let s=62;s<=81;s++) {
    const qs = data.filter(q=>q.s===s);
    assert.equal(qs.length,50);
    assert.equal(qs.reduce((sum,q)=>sum+q.p,0),100);
  }
  for (const q of data) {
    assert.ok(Number.isInteger(q.a) && q.a>=0 && q.a<=5, q.id);
    for (const key of ['img','fig','context','fullImage']) if(q[key]) assert.ok(files.has(q[key]),q[key]);
  }
});

test('opening today does not count unanswered questions as solved', () => {
  const a = app();
  a.run('ensureToday()');
  assert.match(a.run('viewHome()'), /오늘 푼 문제<b>0 \/ 10/);
});

test('exclude solved applies immediately and after a date change', () => {
  const a = app();
  a.run("DATA.slice(0,990).forEach(q=>S.solved[q.id]={d:todayStr(),ok:true}); view={name:'today'}; toggleExclude();");
  assert.equal(a.run('ensureToday().length'),10);
  assert.equal(a.run('ensureToday().some(q=>S.solved[q.id])'),false);
  a.run('S.today.date="2000-01-01"');
  assert.equal(a.run('ensureToday().some(q=>S.solved[q.id])'),false);
});

test('resume includes prior answers in the result score', () => {
  const a = app();
  a.run("startSession('session',0,62); answer('62-01',1); startSession('session',0,62,true)");
  assert.equal(a.run('solve.idx'),1);
  assert.equal(a.run('solve.answered["62-01"].ok'),true);
  assert.equal(a.run('solve.answered["62-01"].pick'),1);
  a.run('finishSession()');
  assert.match(a.run('document.getElementById("scorebox").innerHTML'), /1 <small>\/ 100점/);
});

test('answering again preserves the earlier date history', () => {
  const a = app({solved:{'62-01':{d:'2020-01-01',ok:false}},wrong:['62-01']});
  a.run("openQ('62-01');answer('62-01',1)");
  assert.equal(a.run('datesMap()["2020-01-01"][0]'),'62-01');
  assert.equal(a.run('S.history["2020-01-01"]["62-01"].ok'),false);
  assert.equal(a.run('S.history[todayStr()]["62-01"].ok'),true);
});

test('invalid backups cannot be persisted or injected into rendered markup', () => {
  const a = app();
  for(const bad of [{wrong:{}},{marks:'oops'},{solved:{'62-01':{d:'<img src=x>',ok:true}}},{notes:{'62-01':{}}},[]]) {
    assert.throws(()=>a.run(`normalizeState(${JSON.stringify(bad)})`));
  }
  const corrupt = app({wrong:{}});
  assert.equal(corrupt.run('S.wrong.length'),0);
  assert.equal(a.run('normalizeState({solved:{},wrong:[],marks:[],notes:{}}).wrong.length'),0);
});

test('timer uses elapsed time and is visible while solving', () => {
  const a = app();
  a.run("startSession('today');timerToggle()");
  a.advance(65000);
  a.run('timerTick()');
  assert.equal(a.run('timerState.left'),535);
  assert.match(a.run('viewSolve()'),/id="timerText"/);
});

test('wrong-note era view changes the grouping', () => {
  const a = app();
  a.run("S.wrong=['62-01','62-03']; wrongFilter='era'");
  assert.match(a.run('viewWrong()'),/section-title/);
});

test('fewer than ten unsolved questions never produces duplicates or solved questions', () => {
  const a=app();
  a.run('DATA.slice(0,997).forEach(q=>S.solved[q.id]={d:todayStr(),ok:true});S.excludeSolved=true');
  assert.equal(a.run('drawToday().length'),3);
  assert.equal(a.run('new Set(drawToday().map(q=>q.id)).size'),3);
  a.run('DATA.forEach(q=>S.solved[q.id]={d:todayStr(),ok:true})');
  assert.equal(a.run('drawToday().length'),0);
});

test('invalid import leaves current memory and storage intact', () => {
  const a=app();
  a.run("openQ('62-01');answer('62-01',1)");
  const before=a.storage.get('kh_state_v1');
  a.import({wrong:{}});
  assert.equal(a.storage.get('kh_state_v1'),before);
  assert.equal(a.run('S.solved["62-01"].ok'),true);
  a.import({solved:{'62-02':{d:'2020-01-01',ok:false}},wrong:['62-02']});
  assert.equal(a.run('S.history["2020-01-01"]["62-02"].ok'),false);
  assert.equal(a.run('view.name'),'home');
});

test('saved state round trip preserves history, notes, marks, and answers', () => {
  const a=app();
  a.run("openQ('62-01');answer('62-01',1);S.notes['62-01']='복습 메모 <본문>';S.marks=['62-01'];saveState()");
  const b=app(JSON.parse(a.storage.get('kh_state_v1')));
  assert.equal(b.run('S.solved["62-01"].pick'),1);
  assert.equal(b.run('S.notes["62-01"]'),'복습 메모 <본문>');
  assert.equal(b.run('S.marks[0]'),'62-01');
  assert.equal(b.run('Object.keys(S.history).length'),1);
});

test('timer pause, reset and expiry keep display state consistent', () => {
  const a=app();
  a.run('timerStart()');a.advance(7000);a.run('timerStop()');
  assert.equal(a.run('timerState.left'),593);
  a.advance(10000);a.run('timerTick()');
  assert.equal(a.run('timerState.left'),593);
  a.run('timerReset();timerStart()');a.advance(601000);a.run('timerTick()');
  assert.equal(a.run('timerState.left'),0);
  assert.equal(a.run('timerState.running'),false);
});

test('all 32 short scan question titles show their topic', () => {
  const a=app();
  const short=a.run("DATA.filter(q=>(q.q||'').replace(/\\s+/g,' ').trim().length<10)");
  assert.equal(short.length,32);
  for(const q of short){
    assert.equal(a.run(`qTitle(BY_ID[${JSON.stringify(q.id)}])`),'📷 자료 문제 · '+q.t,q.id);
  }
});

test('today, question lists and wrong notes share the improved title', () => {
  const a=app();
  const title='📷 자료 문제 · 동예의 제천 행사';
  assert.ok(a.run('qRow(BY_ID["63-02"],0)').includes(title));
  assert.ok(a.run('listRow(BY_ID["63-02"])').includes(title));
  a.run('S.wrong=["63-02"]');
  assert.ok(a.run('viewWrong()').includes(title));
});

test('titles escape markup, preserve complete questions, and have a fallback', () => {
  const a=app();
  assert.equal(a.run('qTitle({q:"다음",t:"<자료>&"})'),'📷 자료 문제 · &lt;자료&gt;&amp;');
  assert.equal(a.run('qTitle({q:"",s:63,n:2})'),'제63회 2번');
  assert.equal(a.run('qTitle({q:"다음 자료에 대한 설명은?",t:"다른 제목"})'),'다음 자료에 대한 설명은?');
});

test('browser back returns through app screens and remains at home', () => {
  const a=app(null,true);
  a.run("go({name:'session',s:67});sessFilter.kw='정책';openQ('67-47')");
  a.history.back();
  assert.equal(a.run('view.name'),'session');
  assert.equal(a.run('view.s'),67);
  assert.equal(a.run('sessFilter.kw'),'정책');
  a.history.back();
  assert.equal(a.run('view.name'),'home');
  a.history.back();
  assert.equal(a.run('view.name'),'home');
  assert.equal(a.run('navDepth'),1);
});

test('browser back and forward preserve answers within the same attempt', () => {
  const a=app(null,true);
  a.run("startSession('session',46,67);answer('67-47',3);nextQ();answer('67-48',1)");
  a.history.back();
  assert.equal(a.run('solve.list[solve.idx].id'),'67-47');
  assert.equal(a.run('Object.keys(solve.answered).length'),2);
  a.history.forward();
  assert.equal(a.run('solve.list[solve.idx].id'),'67-48');
  assert.equal(a.run('solve.answered["67-47"].pick'),3);
  const b=app(JSON.parse(a.storage.get('kh_state_v1')),true,a.history.state);
  assert.equal(b.run('solve.list[solve.idx].id'),'67-48');
  assert.equal(b.run('solve.answered["67-48"].pick'),1);
});

test('in-app back button returns to the actual originating list', () => {
  const a=app(null,true);
  a.run("go({name:'eralist',e:2});openQ('62-18');backFromSolve()");
  assert.equal(a.run('view.name'),'eralist');
  assert.equal(a.run('view.e'),2);
});

test('all shared passages appear identically on both related questions', () => {
  const a=app();
  const pairs=[['62-49','62-50'],['63-47','63-48'],['66-30','66-31'],['67-47','67-48'],['69-47','69-48'],['72-47','72-48']];
  for(const [first,second] of pairs){
    const file=a.run(`BY_ID[${JSON.stringify(first)}].context`);
    assert.ok(file,first);
    assert.equal(a.run(`BY_ID[${JSON.stringify(second)}].context`),file);
    for(const id of [first,second]){
      a.run(`openQ(${JSON.stringify(id)})`);
      assert.ok(a.run('viewSolve()').includes('images/'+file),id);
    }
  }
});

test('era and subject filters combine and survive browser back', () => {
  const a=app(null,true);
  a.run("go({name:'eralist',e:2});setSubject('경제·사회')");
  assert.equal(a.run('eraFilter.subject'),'경제·사회');
  assert.ok(a.run('viewEraList()').includes('주제 선택'));
  a.run("openQ('62-12')");a.history.back();
  assert.equal(a.run('view.e'),2);
  assert.equal(a.run('eraFilter.subject'),'경제·사회');
  a.run("go({name:'eralist',e:3})");
  assert.equal(a.run('eraFilter.subject'),'all');
});

test('all answers and points match the official 20 exam keys', () => {
  const official=JSON.parse(fs.readFileSync(path.join(root,'tests','fixtures','official-answers.json'),'utf8'));
  const a=app();
  for(const q of a.run('DATA')){
    assert.equal(q.a,official[q.s][q.n].a,q.id+' answer');
    assert.equal(q.p,official[q.s][q.n].p,q.id+' points');
  }
});

test('all 1,000 questions have reviewed era and subject classifications', () => {
  const a=app();
  for(const q of a.run('DATA')){
    assert.ok(Number.isInteger(q.e)&&q.e>=0&&q.e<a.run('ERAS.length'),q.id);
    assert.ok(a.run('SUBJECTS').includes(q.subject),q.id);
    assert.ok(q.x&&q.t,q.id);
    if(q.mode==='img')assert.equal(q.c,null,q.id+' unreliable hidden choices removed');
  }
  const report=JSON.parse(fs.readFileSync(path.join(root,'review','content-audit.json'),'utf8'));
  assert.equal(report.complete,true);
  assert.equal(report.reviewedCount,1000);
});

test('every question renders its complete official source image', () => {
  const a=app();
  const report=JSON.parse(fs.readFileSync(path.join(root,'review','image-audit.json'),'utf8'));
  assert.equal(report.questionCount,1000);
  assert.equal(report.visualReviewedCount,1000);
  const sources=new Map(report.questions.map(q=>[q.id,q]));
  assert.equal(sources.size,1000);
  for(const q of a.run('DATA')){
    const source=sources.get(q.id);
    assert.equal(q.fullImage,source.image,q.id);
    assert.ok(source.width>600&&source.height>200,q.id);
    assert.ok(source.page>=1&&source.page<=12,q.id);
  }
  assert.equal(a.run(`DATA.every(q=>{solve={list:[q],idx:0,answered:{},mode:'free',showExp:{}};return viewSolve().includes('src="images/'+q.fullImage+'"')&&viewSolve().includes('data-full="true"');})`),true);
});

test('reported missing passages use complete source images and offer zoom', () => {
  const a=app();
  for(const id of ['80-12','80-14','72-35']){
    a.run(`openQ(${JSON.stringify(id)})`);
    const html=a.run('viewSolve()');
    const q=a.run(`BY_ID[${JSON.stringify(id)}]`);
    assert.ok(html.includes('images/'+q.fullImage));
    assert.ok(html.includes('문제 크게 보기'));
    assert.ok(!html.includes('class="qtext"'));
    if(q.fig)assert.ok(!html.includes('src="images/'+q.fig+'"'));
  }
});

test('all questions have five substantive option explanations', () => {
  const a=app();
  const report=JSON.parse(fs.readFileSync(path.join(root,'review','option-audit.json'),'utf8'));
  assert.equal(report.complete,true);
  assert.equal(report.reviewedQuestionCount,1000);
  assert.equal(report.choiceExplanationCount,5000);
  for(const q of a.run('DATA')){
    assert.equal(q.optionExplanations.length,5,q.id);
    for(const note of q.optionExplanations)assert.ok(typeof note==='string'&&note.length>=15,q.id);
    assert.ok(new Set(q.optionExplanations).size>=4,q.id);
  }
});

test('option explanations escape text and distinguish answer from factual truth', () => {
  const a=app();
  const notes=['<script>①</script>','둘째 선지','셋째 선지','넷째 선지','다섯째 선지'];
  const markup=a.run(`renderOptionExplanations({a:3,optionExplanations:${JSON.stringify(notes)}})`);
  assert.equal((markup.match(/<li class="choice-note /g)||[]).length,5);
  assert.ok(markup.includes('&lt;script&gt;'));
  assert.ok(!markup.includes('<script>'));
  assert.equal((markup.match(/정답 선택지/g)||[]).length,1);
  assert.ok(!markup.includes('옳은 설명'));
  const annulled=a.run('renderOptionExplanations(BY_ID["63-42"])');
  assert.ok(annulled.includes('전원 정답 처리'));
  assert.ok(!annulled.includes('정답 선택지'));
});

test('question search includes individual option explanations', () => {
  const a=app();
  assert.equal(a.run('questionSearch({id:"sample",optionExplanations:["북학파의 연행 경험"]},"연행 경험")'),true);
  assert.equal(a.run('questionSearch({id:"sample",optionExplanations:["북학파의 연행 경험"]},"없는 검색어")'),false);
});

test('only images still used by the app remain in the delivery folder', () => {
  const a=app();
  const used=new Set(a.run('DATA').flatMap(q=>[q.fullImage,q.context].filter(Boolean)));
  const files=fs.readdirSync(path.join(root,'images')).filter(f=>/\.(webp|png|jpe?g|gif|svg)$/i.test(f));
  assert.equal(used.size,1006);
  assert.equal(files.length,used.size);
  for(const file of files)assert.ok(used.has(file),file+' is unused');
});
