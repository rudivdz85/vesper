import CoreServices
import Foundation
import Testing
@testable import VesperKit

private func openApplication(_ reason: AEKeyword?, id: AEEventID = AEEventID(kAEOpenApplication)) -> NSAppleEventDescriptor {
    let event = NSAppleEventDescriptor(eventClass: AEEventClass(kCoreEventClass), eventID: id, targetDescriptor: nil,
                                       returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
    if let reason { event.setParam(NSAppleEventDescriptor(enumCode: OSType(reason)), forKeyword: AEKeyword(keyAEPropData)) }
    return event
}

@Test func aLoginItemLaunchIsRecognised() {
    #expect(launchedAsLoginItem(openApplication(AEKeyword(keyAELaunchedAsLogInItem))))
}

@Test func aNormalOpenIsNotALoginLaunch() {
    #expect(!launchedAsLoginItem(openApplication(nil)))
    #expect(!launchedAsLoginItem(openApplication(AEKeyword(keyAELaunchedAsServiceItem))))
}

@Test func noEventOrAnotherEventIsNotALoginLaunch() {
    #expect(!launchedAsLoginItem(nil))
    #expect(!launchedAsLoginItem(openApplication(AEKeyword(keyAELaunchedAsLogInItem), id: AEEventID(kAEReopenApplication))))
}
