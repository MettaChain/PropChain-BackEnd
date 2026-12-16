import { InvestmentService } from './investment.service';

describe('InvestmentService', () => {
  let service: InvestmentService;

  beforeEach(() => {
    service = new InvestmentService();
  });

  describe('findAll (#1657)', () => {
    it('returns the first page with default pagination metadata', () => {
      const result = service.findAll();

      expect(result.page).toBe(1);
      expect(result.limit).toBe(20);
      expect(result.total).toBe(57);
      expect(result.totalPages).toBe(3);
      expect(result.data).toHaveLength(20);
      expect(result.data[0]).toEqual({ id: 1, property: 'Property 1', amount: 1000 });
      expect(result.data[result.data.length - 1].id).toBe(20);
    });

    it('returns the requested page using (page - 1) * limit as the offset', () => {
      const result = service.findAll(2, 20);

      expect(result.page).toBe(2);
      expect(result.data).toHaveLength(20);
      expect(result.data[0].id).toBe(21);
      expect(result.data[result.data.length - 1].id).toBe(40);
      expect(result.data[0].amount).toBe(21000);
    });

    it('returns only the remaining items on the last page', () => {
      const result = service.findAll(3, 20);

      expect(result.data).toHaveLength(17);
      expect(result.data[0].id).toBe(41);
      expect(result.data[result.data.length - 1]).toEqual({
        id: 57,
        property: 'Property 57',
        amount: 57000,
      });
      expect(result.totalPages).toBe(3);
    });

    it('supports a custom limit and recomputes totalPages', () => {
      const result = service.findAll(1, 10);

      expect(result.limit).toBe(10);
      expect(result.data).toHaveLength(10);
      expect(result.totalPages).toBe(6);
      expect(result.total).toBe(57);
    });

    it('returns an empty data array for a page beyond the end while keeping metadata', () => {
      const result = service.findAll(100, 20);

      expect(result.data).toEqual([]);
      expect(result.page).toBe(100);
      expect(result.limit).toBe(20);
      expect(result.total).toBe(57);
      expect(result.totalPages).toBe(3);
    });

    it('clamps a zero or negative page to 1', () => {
      expect(service.findAll(0, 10).page).toBe(1);
      expect(service.findAll(-5, 10).page).toBe(1);
      expect(service.findAll(0, 10).data[0].id).toBe(1);
    });

    it('clamps a zero or negative limit to 1', () => {
      const zero = service.findAll(1, 0);
      const negative = service.findAll(1, -3);

      expect(zero.limit).toBe(1);
      expect(zero.data).toHaveLength(1);
      expect(zero.totalPages).toBe(57);
      expect(negative.limit).toBe(1);
      expect(negative.data).toHaveLength(1);
    });

    it('floors fractional page and limit values before slicing', () => {
      const result = service.findAll(2.9, 10.9);

      expect(result.page).toBe(2);
      expect(result.limit).toBe(10);
      expect(result.data[0].id).toBe(11);
      expect(result.data).toHaveLength(10);
      expect(result.totalPages).toBe(6);
    });

    it('keeps every seeded investment consistent (id, property label and amount)', () => {
      const all = service.findAll(1, 100).data;

      expect(all).toHaveLength(57);
      all.forEach((investment, index) => {
        const id = index + 1;
        expect(investment).toEqual({
          id,
          property: `Property ${id}`,
          amount: id * 1000,
        });
      });
    });
  });
});
