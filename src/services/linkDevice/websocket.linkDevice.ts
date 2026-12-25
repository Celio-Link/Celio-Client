import {LinkDeviceBase} from './linkDeviceConnection';
import {Command, DATA_ARRAY_LENGTH, DataArray, LinkStatus, UInt8} from '../../shared/linkExchange/common';
import {Subject} from 'rxjs';
import {DeviceType} from '../linkdevice.service';

const WEBSOCKET_LOCAL_URL: string = "http://localhost:51784";
const WEBSOCKET_PROTOCOL: string = "celio_online";

interface WsMessage {
  type: string;
  body: UInt8[] | string | number;
}

export class WebsocketLinkDevice extends LinkDeviceBase {

  protected readonly closeSubject = new Subject<void>();

  private versionRequest?: {
    resolve: (value: boolean) => void;
    reject: (reason?: any) => void;
    timeout: ReturnType<typeof setTimeout>;
  };

  constructor(private socket: WebSocket) {
    super();

    this.socket.onmessage = (event) => {

      let message: WsMessage = JSON.parse(event.data);

      switch (message.type) {
        case "data":
          this.receiveData(message);
          break;
        case "status":
          this.receiveStatus(message);
          break;
        case "version":
          this.handleVersion(message);
          break;
      }
    }

    this.socket.onclose = () => {
      this.disconnectSubject.next();
    }

    this.socket.onerror = () => {
      socket?.close();
    };
  }

  override type(): DeviceType {
    return DeviceType.Mgba;
  }

  static async open(): Promise<WebsocketLinkDevice> {
    return new Promise((resolve, reject) => {

        console.log("Trying to connect...");

        let socket = new WebSocket(WEBSOCKET_LOCAL_URL, WEBSOCKET_PROTOCOL);

        socket.onopen = () => {
          console.log("Connected!");
          let websocketLinkDevice = new WebsocketLinkDevice(socket);
          websocketLinkDevice.checkVersion()
            .then((correctVersion: boolean) => {
              if (correctVersion) {
                resolve(websocketLinkDevice);
              }
              else {
                reject(new Error("Incorrect version"))
                socket.close();
              }
            })
        };

        socket.onerror = () => {
          socket?.close();
          reject(new Error("Connection failed"));
        };
    })
  }

  checkVersion(): Promise<boolean> {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Socket not connected"));
    }

    return new Promise((resolve, reject) => {
      this.versionRequest = {
        resolve,
        reject,
        timeout: setTimeout(() => {
          this.versionRequest = undefined;
          resolve(false);
        }, 1000),
      };
      let wsMessage: WsMessage = {type: "versionRequest", body: ""}
      this.socket.send(JSON.stringify(wsMessage));
    });
  }

  private receiveData(message: WsMessage) {
    const buffer = message.body as UInt8[];

    const dataArray = Array.from({ length: DATA_ARRAY_LENGTH }, (_, i) =>
      buffer[i] as UInt8
    ) as DataArray;

    this.dataSubject.next(dataArray);
  }

  private receiveStatus(message: WsMessage) {
    this.statusSubject.next(Number(message.body as number) as LinkStatus);
  }

  private handleVersion(message: WsMessage) {
    if (this.versionRequest && message.body as string == "0.3") {
      clearTimeout(this.versionRequest.timeout);
      this.versionRequest.resolve(true);
      this.versionRequest = undefined;
    }
  }

  disconnect(): Promise<void> {
    this.socket.close();
    this.disconnectSubject.next();
    return Promise.resolve();
  }

  isConnected(): boolean {
    return false;
  }

  sendCommand(command: Command): Promise<boolean> {
    if (this.socket?.readyState != this.socket?.OPEN) return Promise.resolve(false);
    let wsMessage: WsMessage = {type: "command", body: Array.from(command.serialize()) as UInt8[]}
    this.socket?.send(JSON.stringify(wsMessage));
    return Promise.resolve(true);
  }

  sendData(data: DataArray): Promise<boolean> {
    if (this.socket?.readyState != this.socket?.OPEN) return Promise.resolve(false);
    let wsMessage: WsMessage = {type: "data", body: data}
    this.socket?.send(JSON.stringify(wsMessage))
    return Promise.resolve(true);
  }

  sendDataRaw(data: Uint8Array): Promise<boolean> {
    throw Error("Not implemented!");
  }

}
