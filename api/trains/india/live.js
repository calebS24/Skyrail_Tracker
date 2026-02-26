import { createTrains, filterTrainsByQuery } from "../../_lib/liveData.js";

export default function handler(req, res) {
  const query = `${req.query?.query || ""}`.trim();
  const rows = filterTrainsByQuery(createTrains(), query);
  res.status(200).json({ data: rows });
}
