type WriteBufferCall = [GPUBuffer, number, ArrayBuffer | ArrayBufferView, number?, number?];
type MockedDevice = { mock: { queue: { writeBuffer: { mock: { calls: unknown[][] } } } } };

function callsOf(device: MockedDevice): WriteBufferCall[] {
  return device.mock.queue.writeBuffer.mock.calls as WriteBufferCall[];
}

// TypeGPU only uploads bytes, so data offsets and sizes are in bytes
function bytesOf([, , data, dataOffset = 0, size]: WriteBufferCall): Uint8Array {
  const all = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  return all.subarray(dataOffset, size === undefined ? undefined : dataOffset + size);
}

// Every `writeBuffer` call as `[buffer, offset, uploaded byte count]`
export function uploads(device: MockedDevice): [GPUBuffer, number, number][] {
  return callsOf(device).map((call) => [call[0], call[1], bytesOf(call).byteLength]);
}

// What the buffer of the given call holds after all recorded writes, starting from zeros
export function gpuContents(device: MockedDevice, callIndex = 0): ArrayBuffer {
  const calls = callsOf(device);
  const target = calls[callIndex]?.[0] as GPUBuffer;
  const contents = new Uint8Array(target.size);
  for (const call of calls) {
    if (call[0] === target) {
      contents.set(bytesOf(call), call[1]);
    }
  }
  return contents.buffer;
}
