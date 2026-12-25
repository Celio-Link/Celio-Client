import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';

export enum ToastType {
  Warning = 'warning',
  Error = 'error',
  Info = 'info',
}

export interface ToastMessage {
  text: string;
  type: ToastType;
  duration: number;
}

@Injectable({
  providedIn: 'root'
})
export class ToastService {
  private toastSubject = new Subject<ToastMessage>();

  toast$ = this.toastSubject.asObservable();

  show(text: string, type: ToastMessage['type'] = ToastType.Warning, duration = 3000) {
    if (type === ToastType.Error) {
      console.error(text);
    }
    this.toastSubject.next({ text, type, duration });
  }
}
