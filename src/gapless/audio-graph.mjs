// Called synchronously before Pear/plugins connect the source. Keep the original
// source identity and all connection overloads, but mix the prefix into the same
// downstream graph (including other audio plugins). Never create/close a context.
export function prepareNativeGraph(context, source) {
	const connect = source.connect.bind(source), disconnect = source.disconnect.bind(source);
	const priorConnect = Object.getOwnPropertyDescriptor(source, "connect");
	const priorDisconnect = Object.getOwnPropertyDescriptor(source, "disconnect");
	const delay = context.createDelay(1.1);
	const gate = context.createGain();
	const bus = context.createGain();
	const connectBus = bus.connect.bind(bus);
	const disconnectBus = bus.disconnect.bind(bus);
	try {
		Reflect.apply(connect, source, [delay]);
		delay.connect(gate).connect(bus);
		Object.defineProperties(source, {
			connect: {
				configurable: true,
				writable: true,
				value: (...args) => Reflect.apply(connectBus, bus, args)
			},
			disconnect: {
				configurable: true,
				writable: true,
				value: (...args) => {
					Reflect.apply(disconnectBus, bus, args);
				}
			}
		});
	} catch (error) {
		if (priorConnect) Object.defineProperty(source, "connect", priorConnect);
		else delete source.connect;
		if (priorDisconnect) Object.defineProperty(source, "disconnect", priorDisconnect);
		else delete source.disconnect;
		try {
			Reflect.apply(disconnect, source, [delay]);
		} catch {}
		delay.disconnect();
		gate.disconnect();
		bus.disconnect();
		throw error;
	}
	return {
		context,
		delay,
		gate,
		bus
	};
}
export function resetNativeGraph(graph) {
	graph.gate.gain.cancelScheduledValues(graph.context.currentTime);
	graph.gate.gain.setValueAtTime(1, graph.context.currentTime);
	graph.delay.delayTime.value = 0;
}
