import { lookup } from "node:dns";
import { request } from "node:https";
import { isIP } from "node:net";

const isFakeIp = ({ address }) => isIP(address) === 4 && /^198\.(?:18|19)\./.test(address);

/** Bootstrap over a fixed public address while retaining the resolver's TLS hostname. */
const queryPublicDns = (hostname, type, signal) => new Promise((resolve, reject) => {
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", type === 1 ? "A" : "AAAA");
  const req = request(url, {
    headers: { Accept: "application/dns-json" },
    agent: false,
    signal,
    lookup: (_hostname, options, callback) => {
      if (options.all) callback(null, [{ address: "1.1.1.1", family: 4 }]);
      else callback(null, "1.1.1.1", 4);
    },
  }, response => {
    if (response.statusCode !== 200) {
      response.destroy();
      reject(new Error("Public DNS lookup failed"));
      return;
    }
    response.setEncoding("utf8");
    let body = "";
    response.on("data", chunk => {
      body += chunk;
      if (body.length > 16_384) req.destroy(new Error("Public DNS response exceeds the size limit"));
    });
    response.on("error", reject);
    response.on("end", () => {
      try {
        const result = JSON.parse(body);
        if (result.Status !== 0 || result.TC) throw new Error("Public DNS lookup failed");
        const answers = result.Answer ?? [];
        if (!Array.isArray(answers)) throw new Error("Invalid public DNS response");
        const addresses = answers.filter(answer => answer.type === type).map(answer => {
          if (isIP(answer.data) !== (type === 1 ? 4 : 6)) throw new Error("Invalid public DNS address");
          return { address: answer.data, family: type === 1 ? 4 : 6 };
        });
        resolve(addresses);
      } catch (error) { reject(error); }
    });
  });
  req.setTimeout(5_000, () => req.destroy(new Error("Public DNS lookup timed out")));
  req.on("error", reject);
  req.end();
});

/** Only TUN fake-IP answers use public DNS; callers still validate and pin every result. */
export const createPasteImageResolve = ({ resolve = lookup, query = queryPublicDns, signal } = {}) => (hostname, options, callback) => {
  resolve(hostname, options, (error, addresses) => {
    if (error || !addresses.length || !addresses.every(isFakeIp)) {
      callback(error, addresses);
      return;
    }
    Promise.all([query(hostname, 1, signal), query(hostname, 28, signal)])
      .then(results => callback(null, results.flat()), error => callback(error, []));
  });
};
