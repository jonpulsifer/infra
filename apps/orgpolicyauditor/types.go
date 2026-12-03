package cloudfunction

type Message struct {
	Data []byte `json:"data"`
}

type LogEntry struct {
	LogName  string   `json:"logName"`
	Payload  AuditLog `json:"protoPayload"`
	Resource Resource `json:"resource"`
}

type AuditLog struct {
	ServiceName        string             `json:"serviceName"`
	MethodName         string             `json:"methodName"`
	ResourceName       string             `json:"resourceName"`
	AuthenticationInfo AuthenticationInfo `json:"authenticationInfo"`
	AuthorizationInfo  AuthorizationInfo  `json:"authorizationInfo"`
	ServiceData        ServiceData        `json:"serviceData"`
}

type AuthenticationInfo struct {
	PrincipalEmail string `json:"principalEmail"`
}

type AuthorizationInfo struct {
	Resource   string `json:"resource"`
	Permission string `json:"permission"`
	Granted    bool   `json:"granted"`
}

type ServiceData struct {
	Type        string      `json:"@type"`
	PolicyDelta PolicyDelta `json:"policyDelta"`
}

type PolicyDelta struct {
	BindingDeltas []BindingDelta `json:"bindingDeltas"`
}

type BindingDelta struct {
	Action string `json:"action"`
	Member string `json:"member"`
	Role   string `json:"role"`
}
