import http from "k6/http";
import { check } from "k6";
export const options = {
  scenarios: {
    availability: {
      executor: "constant-arrival-rate",
      rate: 200,
      timeUnit: "1s",
      duration: "1m",
      preAllocatedVUs: 300,
      maxVUs: 500,
    },
  },
  thresholds: {
    http_req_duration: ["p(99)<2000"],
    http_req_failed: ["rate<0.01"],
  },
};
export default function () {
  const r = http.get(__ENV.AVAILABILITY_URL, {
    headers: { Authorization: "Bearer " + __ENV.ACCESS_TOKEN },
  });
  check(r, {
    "disponibilidad correcta": (r) =>
      r.status === 200 && Array.isArray(r.json("slots")),
  });
}
