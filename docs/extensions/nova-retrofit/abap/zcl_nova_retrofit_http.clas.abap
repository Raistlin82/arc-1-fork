"! Nova retrofit service: HTTP handler (ADR-0015 of the ARC-1 fork), contract version 1.
"! DOCUMENTATION SAMPLE — ARC-1 never installs it. Basis creates it in the local package $ZNOVA of
"! the S/4HANA development system and attaches it to one HTTP node (SICF), see docs_page/nova-retrofit.md.
"!
"!   GET  <node>/preview?request=ECCK900123
"!   POST <node>/import   body {"request":"ECCK900123","targetRequest":"S4DK900001"|
"!                              "targetRequestType":"K"|"T","targetText":"…","targetSystem":"…",
"!                              "options":{…six booleans…}}
"!
"! Any other path, method, parameter or body shape is refused. The node's own authorization
"! (S_ICF) and the caller's CTS/TMS authorizations still apply.
CLASS zcl_nova_retrofit_http DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_extension.
  PRIVATE SECTION.
    CONSTANTS c_service TYPE string VALUE `nova-retrofit`.
    CONSTANTS c_contract_version TYPE i VALUE 1.
    METHODS reply
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                ir_data   TYPE REF TO data.
    METHODS refuse
      IMPORTING io_server TYPE REF TO if_http_server
                iv_status TYPE i
                iv_reason TYPE string.
ENDCLASS.


CLASS zcl_nova_retrofit_http IMPLEMENTATION.

  METHOD if_http_extension~handle_request.
    TYPES BEGIN OF ty_preview_answer.
    TYPES service          TYPE string.
    TYPES contract_version TYPE i.
    TYPES service_package  TYPE devclass.
    INCLUDE TYPE zcl_nova_retrofit=>ty_preview.
    TYPES END OF ty_preview_answer.
    TYPES BEGIN OF ty_import_answer.
    TYPES service          TYPE string.
    TYPES contract_version TYPE i.
    TYPES service_package  TYPE devclass.
    INCLUDE TYPE zcl_nova_retrofit=>ty_import_result.
    TYPES END OF ty_import_answer.
    DATA ls_preview_answer TYPE ty_preview_answer.
    DATA ls_import_answer TYPE ty_import_answer.
    DATA ls_request TYPE zcl_nova_retrofit=>ty_import_request.

    if_http_extension~flow_rc = if_http_extension=>co_flow_ok.
    DATA(lo_logic) = NEW zcl_nova_retrofit( ).
    DATA(lv_reason) = lo_logic->check_environment( ).
    IF lv_reason IS NOT INITIAL.
      refuse( io_server = server iv_status = 409 iv_reason = lv_reason ).
      RETURN.
    ENDIF.

    DATA(lv_method) = to_upper( server->request->get_header_field( '~request_method' ) ).
    DATA(lv_path) = to_lower( server->request->get_header_field( '~path_info' ) ).

    CASE |{ lv_method } { lv_path }|.
      WHEN `GET /preview`.
        DATA(lv_request) = to_upper( server->request->get_form_field( 'request' ) ).
        IF zcl_nova_retrofit=>is_request_number( lv_request ) = abap_false.
          refuse( io_server = server iv_status = 400 iv_reason = `expected request=<CTS request number>` ).
          RETURN.
        ENDIF.
        MOVE-CORRESPONDING lo_logic->preview( CONV #( lv_request ) ) TO ls_preview_answer.
        ls_preview_answer-service = c_service.
        ls_preview_answer-contract_version = c_contract_version.
        ls_preview_answer-service_package = lo_logic->mv_service_package.
        reply( io_server = server iv_status = 200 ir_data = REF #( ls_preview_answer ) ).

      WHEN `POST /import`.
        " CSRF barrier: a cross-site browser "simple" request carries neither this content type nor
        " a custom header. The extension always sends both.
        IF to_lower( server->request->get_header_field( 'content-type' ) ) NS `application/json`
            OR server->request->get_header_field( 'x-nova-request-id' ) IS INITIAL.
          refuse( io_server = server iv_status = 415
                  iv_reason = `expected Content-Type application/json and X-Nova-Request-Id` ).
          RETURN.
        ENDIF.
        " VERIFY LIVE: /UI2/CL_JSON camel-case mapping of the request body.
        /ui2/cl_json=>deserialize( EXPORTING json        = server->request->get_cdata( )
                                             pretty_name = /ui2/cl_json=>pretty_mode-camel_case
                                   CHANGING  data        = ls_request ).
        ls_request-request = to_upper( ls_request-request ).
        ls_request-target_request = to_upper( ls_request-target_request ).
        IF zcl_nova_retrofit=>is_request_number( ls_request-request ) = abap_false
            OR ( ls_request-target_request IS NOT INITIAL
                 AND zcl_nova_retrofit=>is_request_number( ls_request-target_request ) = abap_false ).
          refuse( io_server = server iv_status = 400 iv_reason = `invalid request or targetRequest` ).
          RETURN.
        ENDIF.
        MOVE-CORRESPONDING lo_logic->import( ls_request ) TO ls_import_answer.
        ls_import_answer-service = c_service.
        ls_import_answer-contract_version = c_contract_version.
        ls_import_answer-service_package = lo_logic->mv_service_package.
        reply( io_server = server iv_status = 200 ir_data = REF #( ls_import_answer ) ).

      WHEN OTHERS.
        refuse( io_server = server iv_status = 404 iv_reason = `unknown operation` ).
    ENDCASE.
  ENDMETHOD.

  METHOD reply.
    " VERIFY LIVE: /UI2/CL_JSON is present (SAP_UI) on the development system.
    DATA(lv_json) = /ui2/cl_json=>serialize( data        = ir_data
                                              pretty_name = /ui2/cl_json=>pretty_mode-camel_case ).
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_header_field( name = 'cache-control' value = 'no-store' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

  METHOD refuse.
    DATA(lv_json) = |\{"service":"{ c_service }","contractVersion":{ c_contract_version },"error":"| &&
                    escape( val = iv_reason format = cl_abap_format=>e_json_string ) && `"}`.
    io_server->response->set_status( code = iv_status reason = `` ).
    io_server->response->set_header_field( name = 'content-type' value = 'application/json; charset=utf-8' ).
    io_server->response->set_cdata( lv_json ).
  ENDMETHOD.

ENDCLASS.
