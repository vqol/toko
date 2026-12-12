const { nanoid } = require("nanoid");
const pLimit = require("p-limit");
const config = require("./config");
const { findService } = require("./extractors");
const { friendlyError } = require("./lib/errors");

const batches = new Map();
const limit = pLimit(config.extractConcurrency);

// accept bare links, <links> and [text](links) as pasted from chat apps.
function normalizeUrl(value) {
  let url = String(value).trim();
  const markdown = url.match(/^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/i);
  if (markdown) url = markdown[1];
  const angled = url.match(/^<(https?:\/\/[^>\s]+)>$/i);
  if (angled) url = angled[1];
  if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(url)) url = `https://${url}`;
  return url;
}

function newItem(url, parentId = null) {
  return { id: nanoid(), url, status: "queued", service: null, result: null, error: null, detail: null, parentId };
}

function createBatch(urls, options = {}) {
  const id = nanoid();
  const batch = {
    id,
    items: urls.map((url) => newItem(normalizeUrl(url))),
    options: {
      quality: options.quality || "auto",
      metadata: options.metadata === true,
    },
    createdAt: Date.now(),
  };
  batches.set(id, batch);
  const cleanup = setTimeout(() => batches.delete(id), config.batchTtlMs);
  cleanup.unref?.();
  return batch;
}

function processBatch(batchId) {
  const batch = batches.get(batchId);
  if (!batch) return Promise.resolve(null);
  return Promise.all(batch.items.map((item) => processItem(batch, item))).then(() => batch);
}

async function processItem(batch, item) {
  const service = findService(item.url);
  if (!service) {
    item.status = "error";
    item.error = "this link isn't supported. check the list of supported services.";
    item.detail = null;
    return;
  }
  item.service = service.id;

  try {
    const result = await limit(() => {
      item.status = "processing";
      return service.extract(item.url, { ...batch.options, playlistLimit: config.maxPlaylistItems });
    });

    if (Array.isArray(result.playlist)) {
      // replace the playlist entry with one item per video.
      const children = result.playlist.slice(0, config.maxPlaylistItems).map((entry) => newItem(entry.url, item.id));
      const index = batch.items.indexOf(item);
      if (index !== -1) batch.items.splice(index, 1, ...children);
      batch.playlists = [...(batch.playlists || []), { title: result.title, count: children.length }];
      await Promise.all(children.map((child) => processItem(batch, child)));
      return;
    }

    item.result = result;
    item.status = "done";
  } catch (error) {
    const { error: message, detail } = friendlyError(error);
    item.status = "error";
    item.error = message;
    item.detail = detail;
  }
}

function getBatch(batchId) {
  return batches.get(batchId) || null;
}

// what the api returns: no internal fields.
function serializeBatch(batch) {
  const items = batch.items.map(({ id, url, status, service, result, error, detail, parentId }) => ({
    id, url, status, service, result, error, detail, parentId,
  }));
  const finished = items.every((item) => item.status === "done" || item.status === "error");
  return { id: batch.id, items, finished, playlists: batch.playlists || [] };
}

module.exports = { createBatch, processBatch, getBatch, serializeBatch, normalizeUrl };
