import { createFlights, filterByQuery } from "../_lib/liveData.js";

export default function handler(req, res) {
  const query = `${req.query?.query || ""}`.trim();
  const rows = filterByQuery(createFlights(), query, [
    "id",
    "airline",
    "from",
    "to",
    "fromCity",
    "toCity",
    "fromState",
    "toState",
    "fromCountry",
    "toCountry",
  ]);
  res.status(200).json({ data: rows });
}
