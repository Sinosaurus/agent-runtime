import { buildPaginatedResult } from '../common/dto/pagination.dto';

describe('buildPaginatedResult', () => {
  it.each([
    [0, 1, 20, 0],
    [1, 1, 20, 1],
    [21, 2, 20, 2],
  ])('calculates total pages for total=%i', (total, page, limit, totalPages) => {
    const items = [{ id: 'item-1' }];

    expect(buildPaginatedResult(items, total, page, limit)).toEqual({
      items,
      total,
      page,
      limit,
      totalPages,
    });
  });
});
