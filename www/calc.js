// Monthly settlement. Inputs are already filtered to one month.
// balance > 0 → member gets money back, < 0 → member owes.
export function settle(members, meals, expenses, deposits) {
  // `active` doubles as the bill-inclusion flag (no dedicated DB column yet):
  // guests (active = false) pay only for meals, never rent or bills.
  const billPayers = members.filter(m => m.active);
  const sum = (rows, f) => rows.reduce((s, r) => s + Number(f(r)), 0);
  const byCat = c => sum(expenses.filter(e => e.category === c), e => e.amount);

  const food = byCat('food');
  const totalMeals = sum(meals, m => m.count);
  const mealRate = totalMeals ? food / totalMeals : 0;
  const sharedEach = billPayers.length ? (byCat('utility') + byCat('other')) / billPayers.length : 0;

  const rows = members.map(m => {
    const myMeals = sum(meals.filter(x => x.member_id === m.id), x => x.count);
    const foodCost = myMeals * mealRate;
    const rent = m.active ? Number(m.rent_share) : 0;
    const shared = m.active ? sharedEach : 0;
    const deposited = sum(deposits.filter(d => d.member_id === m.id), d => d.amount);
    const bought = sum(expenses.filter(e => e.paid_by === m.id), e => e.amount);
    const paid = deposited + bought;
    const cost = foodCost + rent + shared;
    return { id: m.id, name: m.name, meals: myMeals, foodCost, rent, shared, cost, deposited, bought, paid, balance: paid - cost };
  });

  // cash held by whoever manages the fund
  const fund = sum(deposits, d => d.amount) - sum(expenses.filter(e => !e.paid_by), e => e.amount);
  return { mealRate, totalMeals, food, fund, rows };
}
