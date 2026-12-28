import { test, expect } from "vitest";
import { LinkExchangeSession } from '../src/shared/linkExchange/linkExchangeSession';
import { CommandEmitterAbstract } from '../src/shared/linkExchange/commandEmitter/commandEmitter.abstract';
import { StatusEmitter } from '../src/shared/linkExchange/statusEmitter/statusEmitter';
import { LinkDeviceConnection } from '../src/services/linkDevice/linkDeviceConnection';
import { Command, DATA_ARRAY_LENGTH, DataArray, DataPacket, LinkStatus, StatusPacket, UInt8 } from '../src/shared/linkExchange/common';
import { Subject } from 'rxjs';

class FakeCommandEmitter extends CommandEmitterAbstract {
  deliver(sequence: number) {
    this.dataSubject.next(new DataPacket(sequence, new Array(DATA_ARRAY_LENGTH).fill(sequence) as DataArray));
  }
  receiveData(data: DataPacket): void {}
  receiveStatus(status: StatusPacket): void {}
  destroy(): void {}
}

// The device behind the StatusEmitter: records the first byte of each data array it is sent
class FakeConnection {
  readonly statusEvents$ = new Subject<LinkStatus>();
  readonly dataEvents$ = new Subject<DataArray>();
  public deviceData: number[] = [];
  sendData(data: DataArray): Promise<boolean> {
    this.deviceData.push(data[0] as UInt8);
    return Promise.resolve(true);
  }
  sendCommand(command: Command): Promise<boolean> {
    return Promise.resolve(true);
  }
}

function deliverToDevice(sequences: number[]): number[] {
  const commandEmitter = new FakeCommandEmitter();
  const connection = new FakeConnection();
  new LinkExchangeSession(commandEmitter, new StatusEmitter(connection as unknown as LinkDeviceConnection));
  sequences.forEach(sequence => commandEmitter.deliver(sequence));
  return connection.deviceData;
}

test("Delivers packets in order", () => {
  expect(deliverToDevice([0, 1, 2, 3])).toEqual([0, 1, 2, 3]);
});

test("Delivers buffered packets once the missing packet arrives", () => {
  expect(deliverToDevice([0, 2, 3, 1])).toEqual([0, 1, 2, 3]);
});

test("Delivers packets that arrive in reverse order", () => {
  expect(deliverToDevice([3, 2, 1, 0])).toEqual([0, 1, 2, 3]);
});

test("Waits for a missing packet", () => {
  expect(deliverToDevice([0, 2, 3])).toEqual([0]);
});

test("Discards duplicates, also of buffered packets", () => {
  expect(deliverToDevice([0, 0, 2, 2, 1, 1, 3])).toEqual([0, 1, 2, 3]);
});
