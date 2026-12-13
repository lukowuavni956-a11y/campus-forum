import type { NextApiRequest, NextApiResponse } from 'next';

export default async function availableEndpoint(
  _req: NextApiRequest,
  res: NextApiResponse
): Promise<void> {
  res.status(410).json({
    success: false,
    error: '该接口已下线，请使用 /api/trends/place/1',
    code: 'ENDPOINT_GONE'
  });
}
