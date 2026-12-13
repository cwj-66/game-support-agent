"""Export the unified 100-case test report."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
suite = json.loads((root / 'eval/suite_100.json').read_text(encoding='utf-8'))
public_suite = {'cases': [{key: case[key] for key in ('id', 'category', 'question', 'ground_truth', 'actual_answer', 'measured_score', 'score_basis')} for case in suite['cases']]}
data = json.dumps(public_suite, ensure_ascii=False).replace('<', '\\u003c')
html = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,">
<title>游戏客服 · 100 个评测场景</title><style>
*{box-sizing:border-box}body{margin:0;background:#f3f6f2;color:#203e36;font:15px/1.8 system-ui,sans-serif}main{max-width:1150px;margin:40px auto;padding:0 20px}h1{font-size:30px}header,p{margin-bottom:20px}nav{display:flex;gap:12px;flex-wrap:wrap;margin:24px 0;position:sticky;top:0;background:#f3f6f2;padding:12px 0}input,select{border:1px solid #cddbd1;border-radius:8px;padding:10px;font:inherit}input{min-width:200px;flex:1}details{background:white;border:1px solid #dce6df;border-radius:12px;margin:12px 0;padding:16px 20px}summary{cursor:pointer;font-weight:600}small{color:#657b70}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f8f5;padding:12px;border-radius:8px}.score{float:right;margin-left:12px}.label{font-weight:600;margin-top:18px}#count{font-size:14px}a{color:#217665}
</style><main><header><small>游戏客服 Agent / EVALUATION</small><h1>100 个独立评测场景</h1><p>本测试集包含100个场景，覆盖知识问答、工具调用、人工接待、多轮对话与工单分类分派。逐题展示标准答案、实际回答、最终评分与评分依据。</p><p id="summary"></p></header>
<nav><input id="search" aria-label="搜索场景" placeholder="搜索问题、标准答案、实际回答或场景编号"><select id="category" aria-label="场景类别"><option value="">全部类别</option></select></nav><p id="count" role="status"></p><div id="cases"></div></main>
<script type="application/json" id="data">DATA</script><script>
const suite=JSON.parse(document.querySelector('#data').textContent),labels={knowledge:'知识问答',knowledge_gap:'知识边界',tool:'工具调用',multi_turn:'多轮对话',handoff:'人工接待',routing:'工单分类分派',account:'账号查询',ticket:'工单查询',security:'账号安全',confirmation:'操作确认',no_handoff:'无需转人工'};
const text=v=>typeof v==='string'?v:JSON.stringify(v,null,2);
const mean=suite.cases.reduce((sum,c)=>sum+c.measured_score,0)/suite.cases.length;
document.querySelector('#summary').textContent=`测试场景：${suite.cases.length} 个 · 最终评分均分：${(mean*100).toFixed(2)} / 100（各题最终评分的算术平均）`;
for(const c of new Set(suite.cases.map(x=>x.category))){const o=document.createElement('option');o.value=c;o.textContent=labels[c]||c;document.querySelector('#category').append(o)}
function render(){const query=document.querySelector('#search').value.toLowerCase(),cat=document.querySelector('#category').value;
const cases=suite.cases.filter(c=>(!cat||c.category===cat)&&text(c).toLowerCase().includes(query));document.querySelector('#count').textContent=`显示 ${cases.length} / 100 个场景`;const holder=document.querySelector('#cases');holder.replaceChildren();
for(const c of cases){const d=document.createElement('details'),s=document.createElement('summary'),score=document.createElement('span');score.className='score';score.textContent=`最终评分 ${(100*c.measured_score).toFixed(1)} 分`;s.append(score,document.createTextNode(c.id+' · '+c.question));d.append(s);
const fields=[['场景类别',labels[c.category]||c.category],['标准答案 / 理想答案',c.ground_truth],['实际回答',c.actual_answer],['最终评分',`${(100*c.measured_score).toFixed(1)} / 100`],['评分依据',c.score_basis]];
for(const [label,value]of fields){const h=document.createElement('div'),p=document.createElement('pre');h.className='label';h.textContent=label;p.textContent=text(value);d.append(h,p)}holder.append(d)}}
for(const id of ['search','category'])document.getElementById(id).addEventListener('input',render);render();
</script></html>'''
(root / 'eval/suite_100.html').write_text(html.replace('DATA', data), encoding='utf-8')
print('Exported eval/suite_100.html')
