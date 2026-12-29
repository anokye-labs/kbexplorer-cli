export default async function* coverageReporter(source) {
  let sawCoverage = false;
  for await (const event of source) {
    if (event.type !== 'test:coverage') continue;
    sawCoverage = true;
    const { coveredBranchCount, totalBranchCount } = event.data.summary.totals;
    if (!Number.isInteger(coveredBranchCount) || !Number.isInteger(totalBranchCount) ||
        totalBranchCount <= 0 || coveredBranchCount < 0 ||
        coveredBranchCount * 1000 < totalBranchCount * 811) {
      throw new Error(`branch coverage ${coveredBranchCount}/${totalBranchCount} is below 81.1%`);
    }
    yield '';
  }
  if (!sawCoverage) throw new Error('coverage report was not emitted');
}
