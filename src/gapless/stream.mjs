// The initial response belongs to the player and must remain readable. The
// continuation belongs to this plugin: do not tee it into an unread branch.
export async function consumeMediaBody(response, owned, byteLimit, consume, complete, readers) {
	const reader = (owned ? response : response.clone()).body?.getReader();
	if (!reader) return 0;
	readers.add(reader);
	let bytes = 0;
	try {
		while (!complete() && bytes < byteLimit) {
			const { value, done } = await reader.read();
			if (done) break;
			const count = Math.min(value.length, byteLimit - bytes);
			consume(value.subarray(0, count));
			bytes += count;
		}
		return bytes;
	} finally {
		readers.delete(reader);
		// Cancelling a tee can wait for the player branch; never await that here.
		reader.cancel().catch(() => {});
	}
}
