document.addEventListener('submit', (e) => {
  const ask = e.submitter?.dataset.ask || e.target.dataset.confirm;
  if (ask && !confirm(ask)) e.preventDefault();
});
document.querySelector('[data-all]')?.addEventListener('change', (e) => {
  document.querySelectorAll('input[name=ids]').forEach((x) => { x.checked = e.target.checked; });
});
