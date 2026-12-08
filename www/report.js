// Monthly PDF report. Pure: pass jsPDF (with jspdf-autotable applied), base64 TTF fonts and one month's data.
import { settle } from './calc.js';

const INK = [23, 58, 49], TEXT = [33, 48, 43], MUTED = [96, 112, 105], LINE = [213, 222, 214];
const ZEBRA = [243, 246, 241], FOOT = [229, 236, 228], GETS = [44, 122, 75], OWES = [176, 58, 53];
const CATS = {
  food: { label: 'Bazar', hint: 'Groceries for the meal', color: [217, 154, 30] },
  rent: { label: 'Rent', hint: 'Split by rent share', color: [46, 107, 87] },
  utility: { label: 'Bills', hint: 'Electricity, gas, internet', color: [77, 120, 168] },
  other: { label: 'Other', hint: 'Cook, cleaning, repairs', color: [138, 90, 131] },
};
const MEAL_COLS = 8; // members per meal-sheet table before it splits

export function buildReport(jsPDF, fonts, { house, messId, manager, managerName, managers = [], month, currency, members, meals, expenses, deposits, generatedAt = new Date() }) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.addFileToVFS('hind-regular.ttf', fonts.regular); doc.addFont('hind-regular.ttf', 'Hind', 'normal');
  doc.addFileToVFS('hind-bold.ttf', fonts.bold); doc.addFont('hind-bold.ttf', 'Hind', 'bold');
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40;

  const sum = (rows, f) => rows.reduce((s, r) => s + Number(f(r)), 0);
  const money = n => `${n < 0 ? '-' : ''}${currency}${Math.round(Math.abs(n)).toLocaleString('en-US')}`;
  const [yr, mo] = month.split('-').map(Number);
  const monthLabel = new Date(yr, mo - 1, 1).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const shortDate = d => new Date(d + 'T00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const nameOf = id => members.find(m => m.id === id)?.name ?? 'House fund';
  const font = (style, size, color = TEXT) => doc.setFont('Hind', style).setFontSize(size).setTextColor(...color);

  const s = settle(members, meals, expenses, deposits);
  const people = s.rows.filter(r => r.cost || r.paid || members.find(m => m.id === r.id)?.active)
    .sort((a, b) => a.name.localeCompare(b.name));
  const spent = sum(expenses, e => e.amount);
  const deposited = sum(deposits, d => d.amount);

  // ---------- helpers ----------
  let y = 0;
  const heading = (title, note) => {
    if (y > H - 150) { doc.addPage(); y = 70; }
    doc.setFillColor(...CATS.food.color).rect(M, y - 10, 3, 13, 'F');
    font('bold', 13, INK).text(title, M + 10, y);
    if (note) font('normal', 8.5, MUTED).text(note, M + 10, y + 13);
    y += note ? 24 : 12;
  };
  const table = (opts, numeric = []) => {
    doc.autoTable({
      startY: y, margin: { left: M, right: M, top: 56, bottom: 54 }, theme: 'plain',
      styles: { font: 'Hind', fontSize: 8.5, textColor: TEXT, cellPadding: { top: 3.5, bottom: 3.5, left: 5, right: 5 },
        lineColor: LINE, lineWidth: { bottom: 0.5 } },
      headStyles: { fillColor: INK, textColor: 255, fontStyle: 'bold', lineWidth: 0 },
      footStyles: { fillColor: FOOT, textColor: INK, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: ZEBRA },
      showFoot: 'lastPage', // totals only under the full list, not on every page
      ...opts,
      didParseCell: c => { if (numeric.includes(c.column.index)) c.cell.styles.halign = 'right'; opts.didParseCell?.(c); },
    });
    y = doc.lastAutoTable.finalY + 26;
  };
  const empty = text => { font('normal', 9, MUTED).text(text, M + 10, y + 4); y += 30; };
  const note = text => {
    font('normal', 8.5, MUTED); // set before measuring so lines wrap at the right width
    const lines = doc.splitTextToSize(text, W - 2 * M - 10);
    doc.text(lines, M + 10, y - 14);
    y += lines.length * 11;
  };

  // ---------- title band ----------
  doc.setFillColor(...INK).rect(0, 0, W, 96, 'F');
  font('bold', 22, [255, 255, 255]).text(house, M, 44);
  font('normal', 12, CATS.food.color).text(`Monthly report  ·  ${monthLabel}`, M, 66);
  font('normal', 8.5, [200, 214, 206]);
  const right = W - M;
  if (messId) doc.text(`Mess ID   ${messId}`, right, 30, { align: 'right' });
  const managerLine = managers.length
    ? managers.map(m => (m.name ? `${m.name} <${m.email}>` : m.email)).join('  ·  ')
    : (manager ? (managerName ? `${managerName} <${manager}>` : manager) : '');
  if (managerLine) {
    const short = managerLine.length > 72 ? `${managerLine.slice(0, 69)}…` : managerLine;
    doc.text(`Manager   ${short}`, right, 45, { align: 'right' });
  }
  doc.text(`Generated ${generatedAt.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`, right, 60, { align: 'right' });
  y = 126;

  // ---------- summary ----------
  const stats = [
    ['Cost of one meal', `${currency}${s.mealRate.toFixed(2)}`],
    ['Meals eaten', String(s.totalMeals)],
    ['Total spent', money(spent)],
    ['Total deposits', money(deposited)],
    ['Cash in fund', money(s.fund)],
  ];
  const gap = 8, bw = (W - 2 * M - gap * (stats.length - 1)) / stats.length;
  stats.forEach(([label, value], i) => {
    const x = M + i * (bw + gap);
    doc.setDrawColor(...LINE).setLineWidth(0.8).roundedRect(x, y - 14, bw, 50, 6, 6, 'S');
    font('normal', 8, MUTED).text(label, x + 10, y + 2);
    font('bold', 14, i === 0 ? INK : TEXT).text(value, x + 10, y + 24);
  });
  y += 66;

  heading('Where the money went', spent ? `${money(spent)} spent in ${monthLabel}` : undefined);
  if (spent) {
    let x = M;
    for (const [k, c] of Object.entries(CATS)) {
      const w = (sum(expenses.filter(e => e.category === k), e => e.amount) / spent) * (W - 2 * M);
      if (w) doc.setFillColor(...c.color).rect(x, y - 4, w, 8, 'F');
      x += w;
    }
    y += 12;
    table({
      head: [['', 'Category', 'What it covers', 'Amount', 'Share']],
      body: Object.entries(CATS).map(([k, c]) => {
        const v = sum(expenses.filter(e => e.category === k), e => e.amount);
        return ['', c.label, c.hint, money(v), `${spent ? Math.round((v / spent) * 100) : 0}%`];
      }),
      foot: [['', 'Total', '', money(spent), '100%']],
      columnStyles: { 0: { cellWidth: 14 } },
      didDrawCell: c => {
        if (c.section === 'body' && c.column.index === 0) {
          doc.setFillColor(...Object.values(CATS)[c.row.index].color).rect(c.cell.x + 4, c.cell.y + c.cell.height / 2 - 3, 6, 6, 'F');
        }
      },
    }, [3, 4]);
  } else empty('No expenses recorded this month.');

  // ---------- settlement ----------
  heading('Who owes what', `Meal rate ${currency}${s.mealRate.toFixed(2)} per meal. Balance = total paid − total cost.`);
  if (people.length) {
    const tot = k => sum(people, r => r[k]);
    table({
      head: [['Member', 'Meals', 'Meal cost', 'Rent', 'Bills & other', 'Total cost', 'Deposited', 'Bought', 'Total paid', 'Balance']],
      body: people.map(r => [r.name, String(r.meals), money(r.foodCost), money(r.rent), money(r.shared), money(r.cost),
        money(r.deposited), money(r.bought), money(r.paid), `${r.balance >= 0 ? 'Gets' : 'Owes'} ${money(Math.abs(r.balance))}`]),
      foot: [['Total', String(tot('meals')), money(tot('foodCost')), money(tot('rent')), money(tot('shared')), money(tot('cost')),
        money(tot('deposited')), money(tot('bought')), money(tot('paid')), money(tot('balance'))]],
      styles: { font: 'Hind', fontSize: 7.8, textColor: TEXT, cellPadding: { top: 4, bottom: 4, left: 3, right: 3 }, lineColor: LINE, lineWidth: { bottom: 0.5 } },
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 62 }, 9: { fontStyle: 'bold', cellWidth: 62 } },
      didParseCell: c => {
        if (c.section === 'body' && c.column.index === 9) c.cell.styles.textColor = people[c.row.index].balance >= 0 ? GETS : OWES;
      },
    }, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    note(`Balances add up to ${money(tot('balance'))}, the cash left in the house fund (deposits minus what the fund paid for). "Gets" means the house owes that member; "Owes" means the member should pay that amount.`);
  } else empty('No housemates yet.');

  // ---------- meal sheet ----------
  const days = new Date(yr, mo, 0).getDate();
  const eaters = people.filter(r => r.meals || members.find(m => m.id === r.id)?.active);
  const countOf = (id, d) => sum(meals.filter(x => x.member_id === id && x.date === d), x => x.count);
  for (let i = 0; i < Math.max(1, Math.ceil(eaters.length / MEAL_COLS)); i++) {
    const group = eaters.slice(i * MEAL_COLS, (i + 1) * MEAL_COLS);
    if (i === 0 || y > H - 200) { doc.addPage(); y = 70; }
    heading(i ? 'Meal sheet (continued)' : 'Meal sheet', `Meals per person per day, ${monthLabel}`);
    if (!group.length) { empty('No meals recorded.'); break; }
    const dates = Array.from({ length: days }, (_, k) => `${month}-${String(k + 1).padStart(2, '0')}`);
    const fmt = n => (n ? String(n) : '');
    table({
      head: [['Day', ...group.map(r => r.name), 'Day total']],
      body: dates.map(d => [
        new Date(d + 'T00:00').toLocaleDateString('en-GB', { day: '2-digit', weekday: 'short' }),
        ...group.map(r => fmt(countOf(r.id, d))),
        fmt(sum(meals.filter(x => x.date === d), x => x.count)),
      ]),
      foot: [['Total', ...group.map(r => String(r.meals)), String(s.totalMeals)]],
      styles: { font: 'Hind', fontSize: 8, textColor: TEXT, cellPadding: { top: 2.2, bottom: 2.2, left: 4, right: 4 }, lineColor: LINE, lineWidth: { bottom: 0.4 } },
      columnStyles: Object.fromEntries([[0, { cellWidth: 52 }], [group.length + 1, { cellWidth: 56 }],
        ...group.map((_, k) => [k + 1, { cellWidth: (W - 2 * M - 108) / group.length }])]),
    }, group.map((_, k) => k + 1).concat(group.length + 1));
  }

  // ---------- expenses ----------
  heading('Expenses', expenses.length ? `${expenses.length} entries, oldest first` : undefined);
  if (expenses.length) {
    table({
      head: [['Date', 'Description', 'Category', 'Paid by', 'Amount']],
      body: [...expenses].sort((a, b) => a.date.localeCompare(b.date))
        .map(e => [shortDate(e.date), e.note || CATS[e.category].label, CATS[e.category].label, nameOf(e.paid_by), money(e.amount)]),
      foot: [['', 'Total', '', '', money(spent)]],
      columnStyles: { 0: { cellWidth: 50 }, 2: { cellWidth: 60 }, 3: { cellWidth: 80 }, 4: { cellWidth: 70 } },
    }, [4]);
  } else empty('No expenses recorded this month.');

  // ---------- deposits ----------
  heading('Deposits', deposits.length ? 'Cash given to the house fund' : undefined);
  if (deposits.length) {
    table({
      head: [['Date', 'Member', 'Amount']],
      body: [...deposits].sort((a, b) => a.date.localeCompare(b.date)).map(d => [shortDate(d.date), nameOf(d.member_id), money(d.amount)]),
      foot: [['', 'Total', money(deposited)]],
      columnStyles: { 0: { cellWidth: 50 }, 2: { cellWidth: 90 } },
    }, [2]);
    const givers = people.filter(r => r.deposited);
    heading('Deposits by member');
    table({
      head: [['Member', 'Deposited']],
      body: givers.map(r => [r.name, money(r.deposited)]),
      foot: [['Total', money(deposited)]],
      tableWidth: 240, columnStyles: { 1: { cellWidth: 90 } },
    }, [1]);
  } else empty('No deposits recorded this month.');

  // ---------- spending by member ----------
  heading('Spending by member', 'Everything each member paid, plus deposits into the fund');
  const spendRows = members.map(m => {
    const mine = expenses.filter(e => e.paid_by === m.id);
    const cat = c => sum(mine.filter(e => e.category === c), e => e.amount);
    const deposited = sum(deposits.filter(d => d.member_id === m.id), d => d.amount);
    const spent = Object.keys(CATS).reduce((s, c) => s + cat(c), 0);
    return { name: m.name, food: cat('food'), rent: cat('rent'), utility: cat('utility'), other: cat('other'), deposited, total: spent + deposited };
  }).filter(r => r.total).sort((a, b) => b.total - a.total);
  if (spendRows.length) {
    const tot = k => sum(spendRows, r => r[k]);
    table({
      head: [['Member', 'Bazar', 'Rent', 'Bills', 'Other', 'Deposited', 'Total spent']],
      body: spendRows.map(r => [r.name, money(r.food), money(r.rent), money(r.utility), money(r.other), money(r.deposited), money(r.total)]),
      foot: [['Total', money(tot('food')), money(tot('rent')), money(tot('utility')), money(tot('other')), money(tot('deposited')), money(tot('total'))]],
    }, [1, 2, 3, 4, 5, 6]);
  } else empty('No member spending recorded this month.');

  heading('Expenses by member', 'Every expense paid out of a member\'s own pocket');
  const memberExpenses = expenses.filter(e => e.paid_by).sort((a, b) =>
    nameOf(a.paid_by).localeCompare(nameOf(b.paid_by)) || a.date.localeCompare(b.date));
  if (memberExpenses.length) {
    table({
      head: [['Member', 'Date', 'Description', 'Category', 'Amount']],
      body: memberExpenses.map(e => [nameOf(e.paid_by), shortDate(e.date), e.note || CATS[e.category].label, CATS[e.category].label, money(e.amount)]),
      foot: [['', '', 'Total', '', money(sum(memberExpenses, e => e.amount))]],
      columnStyles: { 0: { cellWidth: 80 }, 1: { cellWidth: 50 }, 3: { cellWidth: 60 }, 4: { cellWidth: 70 } },
    }, [4]);
  } else empty('No expenses paid by members this month.');

  // ---------- how it's calculated ----------
  heading('How it is calculated');
  y += 14;
  note([
    `Meal rate = bazar spending (${money(s.food)}) ÷ meals eaten (${s.totalMeals}) = ${currency}${s.mealRate.toFixed(2)}.`,
    'Meal cost = a member\'s meals × meal rate.',
    'Rent = each member\'s rent share. Bills and other shared costs are split equally among members with "Include in bills" on. Guests pay only for their meals.',
    'Total paid = deposits into the house fund + things the member bought for the house with their own money.',
    'Balance = total paid − total cost.',
  ].join('\n'));

  // ---------- header and footer on every page ----------
  const n = doc.getNumberOfPages();
  const messBit = messId ? `  ·  ${messId}` : '';
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    font('normal', 8, MUTED);
    if (i > 1) {
      doc.text(`${house}${messBit}  ·  Monthly report, ${monthLabel}`, M, 34);
      doc.setDrawColor(...LINE).setLineWidth(0.5).line(M, 42, W - M, 42);
    }
    doc.setDrawColor(...LINE).setLineWidth(0.5).line(M, H - 38, W - M, H - 38);
    doc.text(`${house}${messBit}  ·  ${monthLabel}`, M, H - 24);
    doc.text(`Page ${i} of ${n}`, W - M, H - 24, { align: 'right' });
  }
  return doc;
}
