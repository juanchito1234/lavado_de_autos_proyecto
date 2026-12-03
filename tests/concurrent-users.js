import http from "k6/http";
import { sleep } from "k6";
export const options = {
  stages: [
    { duration: "3m", target: 10000 },
    { duration: "1m", target: 10000 },
    { duration: "1m", target: 0 },
  ],
  thresholds: {
    http_req_duration: ["p(99)<2000"],
    http_req_failed: ["rate<0.01"],
  },
};
export default function () {
  http.get(__ENV.AVAILABILITY_URL, {
    headers: { Authorization: "Bearer " + __ENV.ACCESS_TOKEN },
  });
  sleep(5);
}
