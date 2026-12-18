import { MortgageCalculatorService } from './mortgage-calculator.service';

describe('MortgageCalculatorService', () => {
  let service: MortgageCalculatorService;

  beforeEach(() => {
    service = new MortgageCalculatorService();
  });

  // ─── calculate ─────────────────────────────────────────────────────────────

  describe('calculate', () => {
    it('calculates monthly payment correctly', () => {
      // $300,000 property, 20% down, 6% annual rate, 30-year amortization
      const result = service.calculate({
        propertyPrice: 300_000,
        downPaymentPercent: 20,
        annualInterestRate: 6,
        amortizationYears: 30,
      });

      expect(result.downPayment).toBe(60_000);
      expect(result.loanAmount).toBe(240_000);
      // Standard amortization formula: M = 240000 * (0.005 * 1.005^360) / (1.005^360 - 1) ≈ 1438.92
      expect(result.monthlyPayment).toBe(1438.92);
      expect(result.totalPayment).toBe(518_011.2);
      expect(result.totalInterest).toBe(278_011.2);
    });

    it('calculates correctly with zero interest rate', () => {
      const result = service.calculate({
        propertyPrice: 120_000,
        downPaymentPercent: 0,
        annualInterestRate: 0,
        amortizationYears: 10,
      });

      expect(result.loanAmount).toBe(120_000);
      expect(result.monthlyPayment).toBe(1_000); // 120000 / 120
      expect(result.totalInterest).toBe(0);
    });

    it('calculates down payment amount from percent', () => {
      const result = service.calculate({
        propertyPrice: 500_000,
        downPaymentPercent: 10,
        annualInterestRate: 5,
        amortizationYears: 25,
      });

      expect(result.downPayment).toBe(50_000);
      expect(result.loanAmount).toBe(450_000);
    });

    it('returns correct metadata fields', () => {
      const result = service.calculate({
        propertyPrice: 200_000,
        downPaymentPercent: 20,
        annualInterestRate: 4,
        amortizationYears: 15,
      });

      expect(result.propertyPrice).toBe(200_000);
      expect(result.annualInterestRate).toBe(4);
      expect(result.amortizationYears).toBe(15);
    });

    it('rounds monetary values to 2 decimal places', () => {
      const result = service.calculate({
        propertyPrice: 333_333,
        downPaymentPercent: 15,
        annualInterestRate: 3.75,
        amortizationYears: 20,
      });

      const hasAtMostTwoDecimals = (n: number) => Number.isInteger(Math.round(n * 100));
      expect(hasAtMostTwoDecimals(result.monthlyPayment)).toBe(true);
      expect(hasAtMostTwoDecimals(result.totalPayment)).toBe(true);
      expect(hasAtMostTwoDecimals(result.totalInterest)).toBe(true);
    });

    it('totalPayment equals monthlyPayment * amortizationYears * 12', () => {
      const result = service.calculate({
        propertyPrice: 400_000,
        downPaymentPercent: 25,
        annualInterestRate: 5.5,
        amortizationYears: 30,
      });

      expect(result.totalPayment).toBe(Math.round(result.monthlyPayment * 30 * 12 * 100) / 100);
    });

    it('totalInterest equals totalPayment minus loanAmount', () => {
      const result = service.calculate({
        propertyPrice: 250_000,
        downPaymentPercent: 5,
        annualInterestRate: 7,
        amortizationYears: 20,
      });

      expect(result.totalInterest).toBe(
        Math.round((result.totalPayment - result.loanAmount) * 100) / 100,
      );
    });

    it('handles 100% down payment (zero loan)', () => {
      const result = service.calculate({
        propertyPrice: 200_000,
        downPaymentPercent: 100,
        annualInterestRate: 5,
        amortizationYears: 30,
      });

      expect(result.loanAmount).toBe(0);
      expect(result.monthlyPayment).toBe(0);
      expect(result.totalInterest).toBe(0);
    });

    it('produces higher monthly payments for shorter amortization', () => {
      const base = { propertyPrice: 300_000, downPaymentPercent: 20, annualInterestRate: 5 };
      const short = service.calculate({ ...base, amortizationYears: 10 });
      const long = service.calculate({ ...base, amortizationYears: 30 });

      expect(short.monthlyPayment).toBeGreaterThan(long.monthlyPayment);
    });

    it('produces higher monthly payments for higher interest rates', () => {
      const base = { propertyPrice: 300_000, downPaymentPercent: 20, amortizationYears: 25 };
      const low = service.calculate({ ...base, annualInterestRate: 3 });
      const high = service.calculate({ ...base, annualInterestRate: 8 });

      expect(high.monthlyPayment).toBeGreaterThan(low.monthlyPayment);
    });
  });

  // ─── generateAmortizationSchedule ─────────────────────────────────────────

  describe('generateAmortizationSchedule', () => {
    const baseDto = {
      propertyPrice: 300_000,
      downPaymentPercent: 20,
      annualInterestRate: 6,
      amortizationYears: 30,
    };

    it('returns schedule with correct number of entries', () => {
      const { schedule } = service.generateAmortizationSchedule(baseDto);
      expect(schedule).toHaveLength(360);
    });

    it('month numbers run from 1 to numPayments sequentially', () => {
      const { schedule } = service.generateAmortizationSchedule(baseDto);
      schedule.forEach((entry, idx) => {
        expect(entry.month).toBe(idx + 1);
      });
    });

    it('balance reaches (approximately) zero in the final payment', () => {
      const { schedule } = service.generateAmortizationSchedule(baseDto);
      expect(schedule[schedule.length - 1].balance).toBeCloseTo(0, 0);
    });

    it('includes PMI when down payment is below 20%', () => {
      const { schedule } = service.generateAmortizationSchedule({
        ...baseDto,
        downPaymentPercent: 10,
      });
      const firstEntry = schedule[0];
      expect(firstEntry.pmi).toBeGreaterThan(0);
    });

    it('does not include PMI when down payment is at least 20%', () => {
      const { schedule } = service.generateAmortizationSchedule(baseDto);
      // With exactly 20% down PMI should be 0 throughout
      const anyPMI = schedule.some((e) => e.pmi > 0);
      expect(anyPMI).toBe(false);
    });

    it('includes property tax and insurance in each entry when provided', () => {
      const { schedule } = service.generateAmortizationSchedule({
        ...baseDto,
        annualPropertyTax: 3_600,
        annualInsurance: 1_200,
      });
      expect(schedule[0].propertyTax).toBeCloseTo(300, 1);
      expect(schedule[0].insurance).toBeCloseTo(100, 1);
    });

    it('summary totalInterest matches sum of interest entries', () => {
      const { schedule, summary } = service.generateAmortizationSchedule(baseDto);
      const sumInterest = Math.round(schedule.reduce((acc, e) => acc + e.interest, 0) * 100) / 100;
      expect(summary.totalInterest).toBeCloseTo(sumInterest, 0);
    });
  });

  // ─── compareScenarios ──────────────────────────────────────────────────────

  describe('compareScenarios', () => {
    const scenarios = [
      {
        propertyPrice: 300_000,
        downPaymentPercent: 20,
        annualInterestRate: 5,
        amortizationYears: 30,
        label: 'Low Rate',
      },
      {
        propertyPrice: 300_000,
        downPaymentPercent: 20,
        annualInterestRate: 7,
        amortizationYears: 30,
        label: 'High Rate',
      },
    ];

    it('returns one result per scenario', () => {
      const { scenarios: results } = service.compareScenarios(scenarios);
      expect(results).toHaveLength(2);
    });

    it('assigns labels correctly', () => {
      const { scenarios: results } = service.compareScenarios(scenarios);
      expect(results[0].label).toBe('Low Rate');
      expect(results[1].label).toBe('High Rate');
    });

    it('recommendation identifies the scenario with lowest monthly payment', () => {
      const { recommendation } = service.compareScenarios(scenarios);
      expect(recommendation.lowestMonthly).toBe('Low Rate');
    });

    it('recommendation identifies the scenario with lowest total cost', () => {
      const { recommendation } = service.compareScenarios(scenarios);
      expect(recommendation.lowestTotalCost).toBe('Low Rate');
    });

    it('defaults label to "Scenario N" when no label provided', () => {
      const { scenarios: results } = service.compareScenarios([
        {
          propertyPrice: 200_000,
          downPaymentPercent: 20,
          annualInterestRate: 5,
          amortizationYears: 25,
        },
      ]);
      expect(results[0].label).toBe('Scenario 1');
    });
  });

  // ─── exportAmortization ────────────────────────────────────────────────────

  describe('exportAmortization', () => {
    let schedule: ReturnType<typeof service.generateAmortizationSchedule>['schedule'];

    beforeEach(() => {
      ({ schedule } = service.generateAmortizationSchedule({
        propertyPrice: 200_000,
        downPaymentPercent: 20,
        annualInterestRate: 5,
        amortizationYears: 5,
      }));
    });

    it('exports CSV with a header row', () => {
      const csv = service.exportAmortization(schedule, 'csv');
      const firstLine = csv.split('\n')[0];
      expect(firstLine).toContain('Month');
      expect(firstLine).toContain('Payment');
      expect(firstLine).toContain('Balance');
    });

    it('CSV row count matches number of schedule entries plus header', () => {
      const csv = service.exportAmortization(schedule, 'csv');
      const rows = csv.split('\n');
      expect(rows).toHaveLength(schedule.length + 1);
    });

    it('exports text with AMORTIZATION SCHEDULE header', () => {
      const text = service.exportAmortization(schedule, 'text');
      expect(text).toContain('AMORTIZATION SCHEDULE');
    });

    it('defaults to CSV when no format specified', () => {
      const output = service.exportAmortization(schedule);
      expect(output.split('\n')[0]).toContain('Month');
    });
  });
});
