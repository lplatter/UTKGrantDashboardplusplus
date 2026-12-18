/* Optional project baselines. No plan settings flow into Oracle or Forecast. */
'use strict';
const BudgetPlans = (() => {
  let selected = '', period = -1, editing = false, busy = false;
  const pending = () => editing || busy;
  const status = text => { $('#budget-status').textContent = text; };
  const button = (text, onclick, primary=false) => el('button',
    {type:'button', class:primary ? 'btn primary' : 'btn', onclick}, text);
  const note = text => el('p', {class:'hint'}, text);
  const money = n => n == null ? '—' : fmtCents.format(Math.abs(n) < .005 ? 0 : n);
  const sum = a => a.reduce((x,y) => x + y, 0);
  const total = obj => sum(Object.values(obj));
  const names = (...objects) => [...new Set(objects.flatMap(o => Object.keys(o)))];
  const oracle = (project, key) => {
    const result = Object.create(null);
    for (const row of project.categories) {
      const name = row.category.replace(/^\d+\.\s*/, '').trim();
      result[name] = (result[name] || 0) + row[key];
    }
    return result;
  };
  function combine(years, field='amounts') {
    const result = Object.create(null);
    for (const y of years) for (const [name,value] of Object.entries(y[field] || {}))
      result[name] = (result[name] || 0) + value;
    return result;
  }
  const scroll = table => el('div', {class:'bp-scroll'}, table);
  function table(labels, rows) {
    return scroll(el('table', {}, el('thead', {}, el('tr', {}, labels.map(l => el('th', {scope:'col'}, l)))),
      el('tbody', {}, rows.map(row => el('tr', {}, row.map((v,i) => i ? el('td', {}, v) : el('th', {scope:'row'}, v)))))));
  }
  function variance(n) {
    return el('span', {class:n < -.0049 ? 'bp-over' : ''}, money(n));
  }

  // Use the existing scenario's payroll and non-personnel trend. Only the
  // distribution of the latter across categories is specific to this view.
  function projected(p, data, model) {
    const f = model?.forecast.byProject[p.id];
    if (!f || !model.forecast.months.includes(f.end)) return null;
    const out = oracle(p, 'spent');
    const add = (k,v) => { if (v) out[k] = (out[k] || 0) + v; };
    for (const [k,v] of Object.entries(data.current)) add(k,-v);
    const weights = total(data.weights);
    const trend = model.projectOtherTrend(p);
    for (const m of model.forecast.months) {
      if (m > f.end || (f.start && m < f.start)) continue;
      for (const member of model.team) {
        const part = model.personCostParts(p.id,member,m);
        add('Salaries & Wages',part.salary);
        add('Fringe Benefits',part.fringe);
        add('Indirect Costs',part.payroll - part.salary - part.fringe);
        add('Other Direct Costs',part.fees);
      }
      if (weights) {
        const direct = trend / (1 + model.faOf(p.id));
        for (const [k,v] of Object.entries(data.weights)) add(k,direct * v / weights);
        add('Indirect Costs',trend - direct);
      } else add('Unallocated trend',trend);
    }
    return out;
  }

  function detailTable(years, actual) {
    const d = combine(years,'detail');
    const matched = actual.through && actual.complete;
    const fmt = v => v.toLocaleString('en-US',{maximumFractionDigits:2});
    const row = (label,k) => [label,money(d[k]),money(matched ? actual.detail[k] : null)];
    return el('div', {class:'bp-detail'}, el('h3', {}, 'Graduate support'),
      table(['Measure','Plan','RPT007 detail'], [
        ['Graduate student months',fmt(d.months),matched ? fmt(actual.months) : '—'],
        row('Graduate salary','graSalary'), row('Student health insurance','insurance'),
        row('Tuition','tuition'), row('Mandatory fees / student fees','fees')]),
      note('The workbook budgets graduate person-months. Detail counts one month per employee ID with positive net graduate salary by expenditure month, even for partial support. '
        + 'Dollar amounts use posting dates. Oracle student fees stay separate from tuition. A dash means no specific matching charge or incomplete detail.'),
      actual.unidentified ? note('Some graduate salary lines lack employee IDs and cannot contribute to the month count.') : null);
  }

  function compare(p, data) {
    const {plan,actuals,whole} = data;
    const all = period === -1;
    const years = all ? plan.years : [plan.years[period]];
    const actual = all ? whole : actuals[period];
    const approved = oracle(p,'budget');
    const budget = combine(years);
    const spent = all ? oracle(p,'spent') : actual.amounts;
    const available = all || (actual.complete && actual.through);
    const projection = all ? projected(p,data,cardModel) : null;
    const root = el('div', {});
    const metric = (label,v) => el('div', {}, label, el('strong', {}, money(v)));
    const metrics = el('div', {class:'cost-metrics'},
      metric('Original plan',total(budget)), metric('Actual spending',available ? total(spent) : null),
      metric('Plan less actual',available ? total(budget)-total(spent) : null),
      all ? metric('Projected at end',projection ? total(projection) : null) :
        metric('Full grant plan',total(combine(plan.years))));
    const label = DATA.rpt3?.selected ? 'RPT3' : 'FDI';
    const through = actual.through || 'unknown';
    root.append(metrics, note(plan.source + ' · ' + (years[0].start || 'Start unknown') + ' – ' +
      (years.at(-1).end || 'End unknown') + (all ? ' · ' + label + ' summary ' + (DATA.rpt3?.runDate?.slice(0,10) || 'date unknown')
        : ' · RPT007 accounting dates through ' + through)));
    if (plan.years[0].start !== p.start || plan.years.at(-1).end !== p.end)
      root.append(note('Oracle dates have changed since this plan was saved. The plan retains its original periods.'));
    if (!all && years[0].start > DATA.today) root.append(note('This grant year has not started yet.'));
    else if (!actual.complete) root.append(note('Detail coverage is incomplete or posting dates are missing. '
      + (all ? 'The grant totals use the summary.' : 'Yearly actuals are withheld. Check Data & imports.')));
    else if (!all && through < years[0].end)
      root.append(note('The plan covers the full year. Spending is shown only through the last covered date.'));
    if (all && actual.complete && Math.abs(total(actual.amounts)-total(spent)) >= .005)
      root.append(note('Detail through ' + through + ' differs from the summary by ' + money(total(actual.amounts)-total(spent)) +
        '. Check report dates and postings outside the plan dates before comparing years.'));
    const headings = ['Category','Plan',...(all ? [label+' budget'] : []),'Actual','Plan less actual'];
    if (projection) headings.push('Est. at end','Plan less estimate');
    const line = (name,b,o,a,e) => [name, money(b), ...(all ? [money(o)] : []), money(available ? a : null),
      available ? variance(b-a) : '—', ...(projection ? [money(e),variance(b-e)] : [])];
    const rows = names(approved,budget,spent,projection || {}).map(k =>
      line(k,budget[k] || 0,approved[k] || 0,spent[k] || 0,projection?.[k] || 0));
    rows.push(line('Total',total(budget),total(approved),total(spent),projection && total(projection)));
    root.append(el('div', {class:all ? 'bp-comparison' : 'bp-comparison bp-year'},table(headings,rows)),
      note('Negative differences mean spending exceeds the plan. Positive differences are unspent plan amounts. Commitments are separate.'));
    if (all && projection) {
      const f = cardModel.forecast.byProject[p.id];
      root.append(el('details',{class:'bp-explain'},el('summary',{},'How the estimate works · through '+fmtMonth(f.end)),
        note('Forecast replaces current-month expenses with a full modeled month. It includes planned salaries, fringe, fees and overhead through the scenario end. '
          + 'Other costs follow the Forecast trend. This view estimates their category mix from the last 12 completed months and applies the grant rate. '
          + 'When there is no direct spending history, that trend stays unallocated. Future commitments and extra funding are excluded from this expense comparison.'),
        note('Check Forecast for excluded employees and scenario assumptions. The original plan never changes the forecast.')));
    } else if (all) root.append(note('End estimates require an active grant included in a running Forecast.'));
    if (all && years.length > 1) {
      const annualRows = years.map((y,i) => {
        const a = actuals[i], planned = total(y.amounts), spent = total(a.amounts);
        const coverage = y.start > DATA.today ? 'Upcoming' : a.complete ? a.through : 'Incomplete';
        return ['Year '+(i+1), y.start+' – '+y.end, money(planned), coverage,
          money(a.complete ? spent : null), a.complete ? variance(planned-spent) : '—'];
      });
      root.append(el('h3',{},'Grant years'),
        table(['Year','Dates','Plan','Detail through','RPT007 actual','Plan less actual'],annualRows),
        note('Select a period above for category details. Each plan covers its full grant year.'));
    }
    if (plan.rates) {
      root.append(detailTable(years,actual),note('Workbook assumptions · UTK salary growth ' + fmtPct(plan.rates.salary)
        + ' · Insurance growth ' + fmtPct(plan.rates.insurance) + ' · Tuition and fee growth ' + fmtPct(plan.rates.tuition)
        + ' · F&A ' + [...new Set(years.map(y => fmtPct(y.detail.fa)))].join(' / ') + '. These rates are for reference only.'));
    }
    return root;
  }

  function spans(p) {
    if (!p.start || !p.end || p.start >= p.end) return [];
    const years = [];
    let start = p.start;
    while (start <= p.end && years.length < 100) {
      const date = new Date(p.start+'T00:00:00Z');
      date.setUTCFullYear(date.getUTCFullYear()+years.length+1);
      const next = date.toISOString().slice(0,10);
      date.setUTCDate(date.getUTCDate()-1);
      const end = date.toISOString().slice(0,10);
      years.push({start,end:end < p.end ? end : p.end, amounts:{}});
      start = next;
    }
    return years;
  }

  async function post(url, body) {
    if (busy) throw new Error('A budget operation is already in progress.');
    busy = true;
    try {
      const res = await fetch(url,{method:'POST',body});
      const result = await res.json();
      if (!res.ok || result.error) throw new Error(result.error || 'Could not read the plan.');
      return result;
    } finally { busy = false; }
  }

  function editor(p, saved, root) {
    editing = true;
    const cancel = () => { if (!busy) { editing = false; render(); } };
    const revision = saved?.revision || '';
    const original = oracle(p,'budget');
    const annual = spans(p);
    const save = async (plan, remove=false) => {
      if (busy) return;
      status('Saving…');
      try {
        const result = await post(api('/api/budget-plan'), JSON.stringify({project:p.id, revision, plan, remove}));
        if (remove) delete DATA.budgetPlans[p.id];
        else DATA.budgetPlans[p.id] = result.comparison;
        period = -1;
        editing = false;
        render();
        status(remove ? 'Plan removed. Oracle reports and forecast settings are unchanged.' : 'Budget plan saved locally for '+p.shortName+'.');
      } catch (err) { status(err.message); }
    };
    const preview = (plan,back) => {
      if (busy) return;
      const amounts = combine(plan.years);
      const keys = names(original,amounts);
      const diff = keys.some(k => Math.abs((amounts[k] || 0)-(original[k] || 0)) >= .005);
      const columns = plan.years.length > 1 ? plan.years : [];
      const row = (k,value,base) => [k,...columns.map(y => money(k === 'Total' ? total(y.amounts) : y.amounts[k] || 0)),
        money(value),money(base),variance(value-base)];
      const rows = keys.map(k => row(k,amounts[k] || 0, original[k] || 0));
      rows.push(row('Total',total(amounts), total(original)));
      root.replaceChildren(el('h3',{},'Review '+plan.source+' plan · '+p.shortName+' · '+p.id),
        note('Check the grant and dates before saving. '+(p.start || 'Start unknown')+' – '+(p.end || 'End unknown')),
        table(['Category',...columns.map((y,i)=>'Year '+(i+1)),'Plan','Oracle','Plan less Oracle'],rows),
        note(diff ? 'This plan differs from the current Oracle budget. Review each difference before saving.' :
          'All category totals match the current Oracle budget.'),
        el('div',{class:'bp-actions'},button(saved ? 'Replace saved plan' : 'Save budget plan',()=>save(plan),true),
          button('Back',()=>{ if (!busy) back(); }),button('Cancel',cancel)));
      status('');
    };

    function manual(years) {
      const plan = {source:'Manual', years};
      const labels = names(original,...years.map(y=>y.amounts));
      const inputs = [];
      const rows = labels.map(k => [k,...years.map((y,i) => {
        const input = el('input',{type:'number',step:'0.01','aria-label':k+' period '+(i+1),
          value:(y.amounts[k] ?? 0).toFixed(2), required:true});
        inputs.push({input,y,k});
        return input;
      })]);
      const form = el('form',{onsubmit:event=>{
        event.preventDefault();
        for (const {input,y,k} of inputs) y.amounts[k] = input.valueAsNumber;
        if (sum(years.map(y=>total(y.amounts))) <= 0) return status('Enter a positive budget total.');
        preview(plan,()=>manual(years));
      }},el('h3',{},'Manual budget · '+p.shortName),
      note('Enter dollars per category. Zero means no allocation. Use the Oracle categories for this grant.'),
      table(['Category',...years.map(y => y.start && y.end ? y.start+' – '+y.end : 'Grant total')],rows),
      el('div',{class:'bp-actions'},el('button',{type:'submit',class:'btn primary'},'Review plan'),button('Cancel',cancel)));
      root.replaceChildren(form);
      status('');
    }

    function choose() {
      const file = el('input',{type:'file',accept:'.xlsx','aria-label':'UTK budget workbook',onchange:async()=>{
        const upload = file.files[0];
        if (!upload || busy) return;
        status('Checking the workbook…');
        const controls = root.querySelectorAll('input,button');
        controls.forEach(c => c.disabled = true);
        try {
          const plan = await post(api('/api/budget-preview',{project:p.id}),upload);
          preview(plan,choose);
        } catch (err) { status(err.message); }
        finally { controls.forEach(c => c.disabled = false); file.value=''; }
      }});
      root.replaceChildren(el('div',{class:'bp-editor'},
        el('h3',{},'Import UTK budget'),note('Choose a saved .xlsx file with the UTK Budget sheet. Only plan figures are saved after review.'),file,
        el('h3',{},'Enter a budget manually'),note('Start with the current Oracle allocations or enter an amount for each grant year.'),
        el('div',{class:'bp-actions'},button('Grant total by category',()=>manual([{start:p.start,end:p.end,amounts:{...original}}])),
          annual.length > 1 ? button('Enter yearly budgets',()=>manual(annual)) : null,
          saved?.plan.source === 'Manual' ? button('Edit manual plan',()=>manual(structuredClone(saved.plan.years))) : null),
        el('div',{class:'bp-actions'},button('Cancel',cancel),saved ? button('Remove plan',()=>{
          if (window.confirm('Remove only the local budget plan for '+p.shortName+'?')) save(null,true);
        }) : null)));
    }
    choose();
  }

  function render() {
    if (pending()) return;
    const controls = $('#budget-controls'), body = $('#budget-body');
    controls.replaceChildren();
    body.replaceChildren();
    status('');
    if (DATA.budgetPlanError) return status(DATA.budgetPlanError);
    const grants = DATA.projects.filter(p=>p.inDashboard);
    if (!grants.length) return status('Load a grant summary under Data & imports to get started.');
    const plans = DATA.budgetPlans ||= {};
    const p = grants.find(g=>g.id===selected) || grants.find(g=>plans[g.id]) || grants[0];
    selected = p.id;
    const saved = plans[selected];
    const pick = el('select', {class:'btn','aria-label':'Budget grant',onchange:e=>{
      selected = e.target.value; period = -1; render();
    }},grants.map(g=>el('option',{value:g.id,selected:g.id===selected},g.shortName+' · '+g.id+(plans[g.id]?' · Plan':''))));
    const edit = () => {
      controls.replaceChildren(el('strong',{},p.shortName+' · '+p.id));
      status('');
      editor(p,saved,body);
    };
    controls.append(el('label',{},'Grant ',pick));
    if (!saved) {
      body.append(el('div',{class:'bp-editor'},el('h3',{},'Optional budget plan'),
        note('Compare a workbook or manual budget with spending on this grant. Your Oracle reports and forecasts work without a plan.'),
        button('Add budget plan',edit,true)));
      return;
    }
    if (period >= saved.plan.years.length) period = -1;
    if (saved.plan.years.length > 1) controls.append(el('label',{},'Period ',
      el('select',{class:'btn','aria-label':'Budget period',onchange:e=>{period=Number(e.target.value);render();}},
        el('option',{value:-1,selected:period===-1},'Full grant'),
        saved.plan.years.map((y,i)=>el('option',{value:i,selected:i===period},'Year '+(i+1)+' · '+y.start+' – '+y.end)))));
    controls.append(button('Manage plan',edit));
    body.append(compare(p,saved));
  }
  return {render,pending,projected};
})();
