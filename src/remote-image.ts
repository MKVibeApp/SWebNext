import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";

export function publicAddress(address: string) {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}
export function imageUrl(input: string) {
  const url = new URL(input);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error("Invalid image URL");
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) && !publicAddress(hostname))
    throw new Error("Private image addresses are not allowed");
  return url;
}
export async function fetchRemoteImage(
  input: string,
  redirects = 0,
): Promise<Buffer> {
  if (redirects > 3) throw new Error("Too many image redirects");
  const url = imageUrl(input);
  const response = await new Promise<{ data?: Buffer; redirect?: string }>(
    (resolve, reject) => {
      const transport = url.protocol === "https:" ? https : http;
      const request = transport.get(
        url,
        {
          headers: { Accept: "image/*", "User-Agent": "SWebNext" },
          // Validate and pin the resolved address on the actual connection to prevent DNS rebinding.
          lookup: (hostname, options, callback) => {
            lookup(hostname, { all: true }, (error, addresses) => {
              if (error) return callback(error, "", 4);
              const allowed = addresses.filter((address) =>
                publicAddress(address.address),
              );
              if (!allowed.length || allowed.length !== addresses.length)
                return callback(
                  new Error("Private image addresses are not allowed"),
                  "",
                  4,
                );
              if (options.all) callback(null, allowed);
              else callback(null, allowed[0]!.address, allowed[0]!.family);
            });
          },
        },
        (response) => {
          if (
            [301, 302, 303, 307, 308].includes(response.statusCode ?? 0) &&
            response.headers.location
          ) {
            try {
              const redirect = new URL(response.headers.location, url).href;
              response.destroy();
              resolve({ redirect });
            } catch {
              response.destroy();
              reject(new Error("Invalid image redirect"));
            }
            return;
          }
          if (response.statusCode !== 200) {
            response.destroy();
            reject(new Error("Image host returned an error"));
            return;
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          response.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > 10 * 1024 * 1024)
              response.destroy(new Error("Image too large"));
            else chunks.push(chunk);
          });
          response.on("error", reject);
          response.on("end", () => resolve({ data: Buffer.concat(chunks) }));
        },
      );
      const timer = setTimeout(
        () => request.destroy(new Error("Image request timed out")),
        20000,
      );
      request.on("close", () => clearTimeout(timer));
      request.on("error", reject);
    },
  );
  return response.redirect
    ? fetchRemoteImage(response.redirect, redirects + 1)
    : response.data!;
}
